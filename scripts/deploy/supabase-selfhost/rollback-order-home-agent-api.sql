-- Rollback for supabase/migrations/20261201090000_order_home_agent_api.sql.
--
-- WARNING: this deletes public.order_contacts, the only place that holds the name
-- and phone of customers whose orders the Muse agents placed. The orders
-- themselves (public.orders) and their Customer Orders mirrors are kept. Back the
-- table up first if the contacts matter:
--   ssh root@HOST "docker exec supabase-db pg_dump -U postgres -d postgres -t public.order_contacts" > order_contacts.sql
--
-- Remove the order-home function and its nginx location as well, or the API
-- answers 500. The admin Orders tab reads order_contacts: deploy a site build
-- without that column list first, or the tab fails to load.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-order-home-agent-api.sql

begin;

drop trigger if exists trg_payment_links_mark_order_paid on public.payment_links;
drop function if exists public.payment_links_mark_order_paid();

drop function if exists public.agent_home_order_payment_link(text, uuid);
drop function if exists public.agent_create_home_order(text, jsonb, text, boolean);
drop function if exists public.agent_home_orders_by_phone(text);
drop function if exists public.agent_home_order_resolve(text);
drop function if exists public.agent_home_order_view(uuid);
drop function if exists public.oh_int(jsonb, text, int, int);
drop function if exists public.oh_pick(jsonb, text, text[]);
drop function if exists public.oh_text(jsonb, text, int);

-- co_mirror_legacy_order reads order_contacts at run time; replace it before the
-- table goes, so a website order placed in between is still mirrored.
create or replace function public.co_mirror_legacy_order(p_legacy_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  l jsonb;
  u public.users%rowtype;
  v_id uuid;
  v_status text;
  v_notes text;
begin
  select to_jsonb(o) into l from public.orders o where o.id = p_legacy_id;
  if l is null or (l ->> 'archived_at') is not null then
    return null;
  end if;
  select id into v_id from public.customer_orders where legacy_order_id = p_legacy_id;
  if found then
    return v_id;
  end if;
  if (l ->> 'user_id') is not null then
    select * into u from public.users where id = (l ->> 'user_id')::uuid;
  end if;

  v_status := case l ->> 'status' when 'completed' then 'COMPLETED' when 'cancelled' then 'CANCELLED' else 'PENDING' end;
  v_notes := left(nullif(concat_ws(E'\n',
    case when nullif(l ->> 'category', '') is not null then 'Category: ' || (l ->> 'category') end,
    nullif(l ->> 'additional_preferences', '')), ''), 2000);

  insert into public.customer_orders (
    order_no, type, status, created_via, created_by_label, source, customer_user_id, customer_name, customer_phone,
    area, rooms, budget_max, move_in_date, requirement_notes, service_charge_bdt, legacy_order_id, created_at)
  values (
    '', 'HOUSE_SEARCH', v_status, 'customer', 'website-form', 'website', u.id,
    coalesce(nullif(btrim(u.full_name), ''), nullif(btrim(u.name), ''), nullif(btrim(u.email), ''), 'Website customer'),
    public.co_try_phone(u.phone),
    left(nullif(concat_ws(', ', nullif(l ->> 'area', ''), nullif(l ->> 'sub_area', ''), nullif(l ->> 'district', '')), ''), 255),
    case when (l ->> 'rooms')::int between 0 and 50 then (l ->> 'rooms')::int end,
    case when (l ->> 'max_budget')::int >= 0 then (l ->> 'max_budget')::int end,
    (l ->> 'property_need_from')::date, v_notes,
    case when coalesce((l ->> 'cost')::int, 0) > 0 then (l ->> 'cost')::int else public.co_service_charge('HOUSE_SEARCH') end,
    p_legacy_id, coalesce((l ->> 'created_at')::timestamptz, now()))
  returning id into v_id;

  insert into public.customer_order_status_history (order_id, from_status, to_status, reason, actor_type, actor_label)
  values (v_id, null, v_status, 'Order placed on the website', 'system', 'website-form');
  return v_id;
end;
$$;

drop table if exists public.order_contacts;

commit;
