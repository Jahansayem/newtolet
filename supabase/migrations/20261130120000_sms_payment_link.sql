-- Two Bangla texts around payment links.
-- Builds on 20261130090000_sms_outbox.sql (the sms_outbox queue and its worker).
--
-- 1. payment_link: when an admin creates a payment link. Every new ACTIVE link with a valid
--    phone number gets the text; a link without a phone gets nothing.
-- 2. payment_link_paid: when a payment for a link is credited. It replaces the English
--    payment_credited text for that payment, so the customer gets one text, not two.
--
-- The wording lives in supabase/functions/_shared/sms.js.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261130120000_sms_payment_link.sql

begin;

create or replace function public.queue_sms_for_payment_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
begin
  if new.status is distinct from 'ACTIVE' then
    return new;
  end if;
  v_phone := public.co_try_phone(new.customer_phone);
  if v_phone is null then
    return new;
  end if;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values ('payment-link:' || new.id, v_phone, 'payment_link',
          jsonb_build_object('amount', new.amount_bdt, 'code', new.code))
  on conflict (event_key) do nothing;
  return new;
exception when others then
  -- An SMS problem must never block creating a payment link.
  raise warning 'queue_sms_for_payment_link failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.queue_sms_for_payment_link() from public, anon, authenticated;

-- payment_links is created by 20261119090000_payment_links.sql; only attach the
-- trigger where the table exists.
do $$
begin
  if to_regclass('public.payment_links') is not null then
    drop trigger if exists trg_payment_links_queue_sms on public.payment_links;
    create trigger trg_payment_links_queue_sms
    after insert on public.payment_links
    for each row
    execute function public.queue_sms_for_payment_link();
  else
    raise notice 'public.payment_links not found; trigger not created';
  end if;
end;
$$;

-- Same function as in 20261130090000_sms_outbox.sql, plus: a payment made through a
-- payment link gets the Bangla payment_link_paid text instead of payment_credited.
create or replace function public.queue_sms_for_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
  -- payment_transactions.payment_link_id is added outside this repository's migrations,
  -- so read it through jsonb: naming the column directly fails where it is missing.
  v_link_id uuid := nullif(to_jsonb(new) ->> 'payment_link_id', '')::uuid;
begin
  if new.status is distinct from 'credited'
     or (tg_op = 'UPDATE' and old.status is not distinct from 'credited') then
    return new;
  end if;
  -- A bulk status repair of old payments must not text every past customer.
  if new.created_at < now() - interval '30 days' then
    return new;
  end if;

  v_phone := public.co_try_phone(new.customer_phone);
  if v_phone is null and v_link_id is not null then
    select public.co_try_phone(l.customer_phone) into v_phone from public.payment_links l where l.id = v_link_id;
  end if;
  if v_phone is null and new.user_id is not null then
    select public.co_try_phone(u.phone) into v_phone from public.users u where u.id = new.user_id;
  end if;
  if v_phone is null then
    return new;
  end if;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values ('payment-credited:' || new.id, v_phone,
          case when v_link_id is not null then 'payment_link_paid' else 'payment_credited' end,
          jsonb_build_object('amount', new.amount, 'credits', coalesce(new.credits_to_add, 0)))
  on conflict (event_key) do nothing;
  return new;
exception when others then
  -- An SMS problem must never block a payment.
  raise warning 'queue_sms_for_payment failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.queue_sms_for_payment() from public, anon, authenticated;

commit;
