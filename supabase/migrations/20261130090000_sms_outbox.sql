-- SMS outbox: order and payment text messages sent through SMS Gate.
--
-- When a customer order reaches a status the customer should hear about, or a credit
-- payment is credited, one row is queued here. The sms-outbox Edge Function (run by cron
-- on the VPS) claims due rows and hands them to SMS Gate (https://sms-gate.app), which
-- pushes them to the owner's Android phone for sending.
-- See claudedocs/SMS_GATEWAY.md.
--
-- Depends on 20261116090000_customer_orders.sql (customer_orders,
-- customer_order_status_history, co_try_phone).
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261130090000_sms_outbox.sql
-- Roll back: scripts/deploy/supabase-selfhost/rollback-sms-outbox.sql

begin;

create table if not exists public.sms_outbox (
  id bigint generated always as identity primary key,
  -- One row per event, e.g. 'order-status:<history id>'. Stops a re-fired trigger
  -- from texting the customer twice.
  event_key text not null unique,
  phone text not null check (phone ~ '^01[3-9][0-9]{8}$'),
  -- Message wording lives in supabase/functions/_shared/sms.js, keyed by this name.
  template text not null,
  payload jsonb not null default '{}'::jsonb,
  -- pending -> processing -> accepted (SMS Gate took it) -> sent -> delivered
  -- failed: gave up or the phone reported a failure. skipped: too old or unknown template.
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'accepted', 'sent', 'delivered', 'failed', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  gateway_message_id text,
  gateway_state text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  accepted_at timestamptz,
  checked_at timestamptz
);

create index if not exists sms_outbox_due_idx
  on public.sms_outbox (next_attempt_at)
  where status = 'pending';

create index if not exists sms_outbox_open_idx
  on public.sms_outbox (accepted_at)
  where status in ('accepted', 'sent');

-- Service role only: no policies, so anon/authenticated see nothing.
alter table public.sms_outbox enable row level security;
revoke all on public.sms_outbox from anon, authenticated;
grant select, insert, update, delete on public.sms_outbox to service_role;

-- Queue a text when a customer order is created or reaches a status worth a message.
-- Every status change, from the API and the admin panel alike, writes one row to
-- customer_order_status_history, so this is the single place that sees them all.
create or replace function public.queue_sms_for_order_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template text;
  v_order record;
begin
  v_template := case
    when new.from_status is null and new.to_status = 'PENDING' then 'order_received'
    when new.from_status is null then null   -- imported or backfilled order: stay quiet
    when new.to_status = 'PAYMENT_VERIFIED' then 'order_payment_verified'
    when new.to_status = 'MATCHED' then 'order_matched'
    when new.to_status = 'COMPLETED' then 'order_completed'
    when new.to_status = 'CANCELLED' then 'order_cancelled'
    when new.to_status = 'REFUNDED' then 'order_refunded'
  end;
  if v_template is null then
    return new;
  end if;

  select o.order_no, o.customer_phone, o.deleted_at, o.created_at
    into v_order
  from public.customer_orders o
  where o.id = new.order_id;

  if not found or v_order.deleted_at is not null or v_order.customer_phone is null then
    return new;
  end if;
  -- A backfill of old orders must not text every past customer.
  if v_template = 'order_received' and v_order.created_at < now() - interval '1 hour' then
    return new;
  end if;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values ('order-status:' || new.id, v_order.customer_phone, v_template,
          jsonb_build_object('order_no', v_order.order_no))
  on conflict (event_key) do nothing;
  return new;
exception when others then
  -- An SMS problem must never block an order change.
  raise warning 'queue_sms_for_order_status failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.queue_sms_for_order_status() from public, anon, authenticated;

drop trigger if exists trg_customer_order_history_queue_sms on public.customer_order_status_history;
create trigger trg_customer_order_history_queue_sms
after insert on public.customer_order_status_history
for each row
execute function public.queue_sms_for_order_status();

-- Queue a text when a credit payment is credited (auto-credit and admin approval both
-- end in status = 'credited').
create or replace function public.queue_sms_for_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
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
  if v_phone is null and new.user_id is not null then
    select public.co_try_phone(u.phone) into v_phone from public.users u where u.id = new.user_id;
  end if;
  if v_phone is null then
    return new;
  end if;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values ('payment-credited:' || new.id, v_phone, 'payment_credited',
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

drop trigger if exists trg_payment_transactions_queue_sms on public.payment_transactions;
create trigger trg_payment_transactions_queue_sms
after insert or update of status on public.payment_transactions
for each row
execute function public.queue_sms_for_payment();

-- Atomically claim up to p_limit due rows for one worker run. Rows stuck in
-- 'processing' for 10 minutes (worker crashed mid-send) become claimable again; the
-- worker sends a fixed message id, so SMS Gate rejects the repeat instead of sending twice.
create or replace function public.claim_sms_outbox(p_limit integer default 5)
returns setof public.sms_outbox
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.sms_outbox s
  set status = 'processing',
      attempts = s.attempts + 1,
      updated_at = now()
  where s.id in (
    select q.id
    from public.sms_outbox q
    where (q.status = 'pending' and q.next_attempt_at <= now())
       or (q.status = 'processing' and q.updated_at < now() - interval '10 minutes')
    order by q.next_attempt_at
    limit greatest(1, least(coalesce(p_limit, 5), 20))
    for update skip locked
  )
  returning s.*;
end;
$$;

revoke all on function public.claim_sms_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_sms_outbox(integer) to service_role;

commit;
