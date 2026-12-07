-- Order Stats API: read-only reports on Order Home orders (public.orders) for the
-- owner's dashboard (LifeOS). How many orders were placed, how many are paid
-- and unpaid, and how much was paid, per hour, day, week and month.
--
--   1. os_order_facts()             one row per order: is it paid, when, how much
--   2. os_zero()                    the empty count object
--   3. agent_order_stats_series()   one row per hour / day / week / month
--   4. agent_order_stats_summary()  totals, plus the current and previous period
--   5. agent_order_recent()         newest orders, never the customer's contact
--
-- Nothing here writes. No table, index or policy is added. The
-- supabase/functions/order-stats Edge Function (service role) is the only caller.
--
-- What "paid" means. public.orders has no payment column, so it is worked out:
--   paid          the order is past pending_payment (pending / confirmed /
--                 completed) and its payment was not refunded, or it has a
--                 payment record. This is the rule agent_home_order_view() uses.
--   paid_verified the part of paid that has a payment record: a credited gateway
--                 payment on the order, or a PAID payment link under it.
--   unpaid        not paid and not cancelled.
--   cancelled     status cancelled. A cancelled order that was paid is also paid.
--   The orders marked confirmed before the EPS gateway existed (the form then only
--   pretended to take a payment) are paid but not paid_verified.
--   Paid time: the earliest of the gateway payment, the paid link, and the audit
--   entry of staff moving the order out of pending_payment; else the order's
--   creation time.
-- Archived orders are left out of everything.
--
-- Requires 20261025090000 (admin_audit_log, orders.archived_at), 20261116090000
-- (customer_orders), 20261119090000_payment_links.sql, 20261201090000
-- (order_contacts) and 20261207090000 (ls_check_tz). Idempotent.
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261208090000_order_stats_api.sql
-- Rollback: scripts/deploy/supabase-selfhost/rollback-order-stats-api.sql

begin;

do $$
begin
  if to_regclass('public.admin_audit_log') is null then
    raise exception 'Apply 20261025090000_admin_roles_audit_rpcs.sql first.';
  end if;
  if to_regclass('public.customer_orders') is null then
    raise exception 'Apply 20261116090000_customer_orders.sql first.';
  end if;
  if to_regclass('public.payment_links') is null then
    raise exception 'Apply 20261119090000_payment_links.sql first.';
  end if;
  if to_regclass('public.order_contacts') is null then
    raise exception 'Apply 20261201090000_order_home_agent_api.sql first.';
  end if;
  if to_regprocedure('public.ls_check_tz(text)') is null then
    raise exception 'Apply 20261207090000_listing_stats_api.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. One row per order that is not archived.
-- ---------------------------------------------------------------------------
create or replace function public.os_order_facts()
returns table (
  order_id uuid,
  order_no text,
  created_at timestamptz,
  status text,
  is_paid boolean,
  is_verified boolean,
  is_refunded boolean,
  is_cancelled boolean,
  is_messenger boolean,
  paid_at timestamptz,
  amount_bdt bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    c.order_no,
    o.created_at,
    o.status::text,
    f.is_paid,
    f.is_verified,
    f.is_refunded,
    coalesce(o.status = 'cancelled', false),
    k.order_id is not null,
    case when f.is_paid then coalesce(least(t.first_at, l.first_at, a.first_at), o.created_at) end,
    -- What the payment record says was paid; without one, the order's own price.
    case when f.is_paid then round(coalesce(t.amount, l.amount, o.cost, 0))::bigint else 0 end
  from public.orders o
  left join public.customer_orders c on c.legacy_order_id = o.id
  left join public.order_contacts k on k.order_id = o.id
  -- Website checkout: a credited gateway payment on the order itself.
  left join lateral (
    select count(*) as n, min(pt.credited_at) as first_at, sum(pt.amount) as amount
    from public.payment_transactions pt
    where pt.order_id = o.id and pt.status = 'credited'
  ) t on true
  -- A paid payment link under the order, unless that payment was refunded.
  left join lateral (
    select count(*) as n, min(pl.paid_at) as first_at, sum(pl.amount_bdt) as amount
    from public.payment_links pl
    left join public.payment_transactions pp on pp.id = pl.paid_payment_id
    where pl.customer_order_id = c.id and pl.status = 'PAID' and coalesce(pp.status, '') <> 'refunded'
  ) l on true
  -- Staff moved the order out of pending_payment by hand.
  left join lateral (
    select min(g.created_at) as first_at
    from public.admin_audit_log g
    where g.entity_type = 'order' and g.entity_id = o.id::text and g.action = 'order.set_status'
      and g.before ->> 'status' = 'pending_payment'
      and g.after ->> 'status' in ('pending', 'confirmed', 'completed')
  ) a on true
  cross join lateral (
    select
      exists (select 1 from public.payment_transactions rt where rt.order_id = o.id and rt.status = 'refunded')
      or exists (
        select 1 from public.payment_links rl
        join public.payment_transactions rp on rp.id = rl.paid_payment_id
        where rl.customer_order_id = c.id and rp.status = 'refunded') as refunded
  ) r
  cross join lateral (
    select
      (t.n > 0 or l.n > 0) as is_verified,
      (t.n > 0 or l.n > 0 or (coalesce(o.status in ('pending', 'confirmed', 'completed'), false) and not r.refunded)) as is_paid,
      (r.refunded and not (t.n > 0 or l.n > 0)) as is_refunded
  ) f
  where o.archived_at is null;
$$;

create or replace function public.os_zero()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select '{"orders":0,"paid":0,"paid_verified":0,"unpaid":0,"cancelled":0,"refunded":0,"from_messenger":0,"paid_amount_bdt":0,"verified_amount_bdt":0,"payments":0,"payments_amount_bdt":0}'::jsonb;
$$;

-- ---------------------------------------------------------------------------
-- 2. Series: p_count periods of p_unit (hour, day, week, month) in p_tz, the
--    last one being the period that holds p_until (a calendar date; the period
--    holding now when null or in the future). Periods without orders are
--    present with zeros. Weeks start on Monday.
--      orders .. verified_amount_bdt   orders PLACED in the period
--      payments, payments_amount_bdt   orders that BECAME PAID in the period
-- ---------------------------------------------------------------------------
create or replace function public.agent_order_stats_series(
  p_unit text,
  p_count int,
  p_until date default null,
  p_tz text default 'Asia/Dhaka'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_max int;
  v_step interval;
  v_label text;
  v_anchor timestamptz := now();
  v_last timestamp;
  v_first timestamp;
  v_result jsonb;
begin
  perform public.ls_check_tz(p_tz);
  case p_unit
    when 'hour' then v_max := 336; v_step := interval '1 hour'; v_label := 'YYYY-MM-DD"T"HH24:MI';
    when 'day' then v_max := 366; v_step := interval '1 day'; v_label := 'YYYY-MM-DD';
    when 'week' then v_max := 104; v_step := interval '1 week'; v_label := 'YYYY-MM-DD';
    when 'month' then v_max := 60; v_step := interval '1 month'; v_label := 'YYYY-MM';
    else raise exception 'ADMIN_VALIDATION: unit must be hour, day, week or month.';
  end case;
  if p_count is null or p_count < 1 or p_count > v_max then
    raise exception 'ADMIN_VALIDATION: the number of %s must be between 1 and %.', p_unit, v_max;
  end if;
  if p_until is not null then
    -- The last instant of that calendar day, but never later than now.
    v_anchor := least(v_anchor, ((p_until + 1)::timestamp at time zone p_tz) - interval '1 microsecond');
  end if;
  -- Wall-clock time of p_tz from here on, so a month or a week starts where that zone says it does.
  v_last := date_trunc(p_unit, v_anchor at time zone p_tz);
  v_first := v_last - (p_count - 1) * v_step;

  select jsonb_agg(
           public.os_zero() || coalesce(placed.counts, '{}'::jsonb) || coalesce(paid.counts, '{}'::jsonb) || jsonb_build_object(
             'period', to_char(s.slot, v_label),
             'period_start_utc', to_char((s.slot at time zone p_tz) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
           order by s.slot)
  into v_result
  from generate_series(v_first, v_last, v_step) as s(slot)
  left join (
    select date_trunc(p_unit, f.created_at at time zone p_tz) as bucket,
           jsonb_build_object(
             'orders', count(*),
             'paid', count(*) filter (where f.is_paid),
             'paid_verified', count(*) filter (where f.is_verified),
             'unpaid', count(*) filter (where not f.is_paid and not f.is_cancelled),
             'cancelled', count(*) filter (where f.is_cancelled),
             'refunded', count(*) filter (where f.is_refunded),
             'from_messenger', count(*) filter (where f.is_messenger),
             'paid_amount_bdt', coalesce(sum(f.amount_bdt) filter (where f.is_paid), 0),
             'verified_amount_bdt', coalesce(sum(f.amount_bdt) filter (where f.is_verified), 0)) as counts
    from public.os_order_facts() f
    group by 1
  ) placed on placed.bucket = s.slot
  left join (
    select date_trunc(p_unit, f.paid_at at time zone p_tz) as bucket,
           jsonb_build_object('payments', count(*), 'payments_amount_bdt', coalesce(sum(f.amount_bdt), 0)) as counts
    from public.os_order_facts() f
    where f.is_paid
    group by 1
  ) paid on paid.bucket = s.slot;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Summary: every order ever placed, plus the current and the previous hour,
--    day, week and month.
-- ---------------------------------------------------------------------------
create or replace function public.agent_order_stats_summary(p_tz text default 'Asia/Dhaka')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_totals jsonb;
  v_hours jsonb;
  v_days jsonb;
  v_weeks jsonb;
  v_months jsonb;
begin
  perform public.ls_check_tz(p_tz);

  select public.os_zero() || jsonb_build_object(
           'orders', count(*),
           'paid', count(*) filter (where f.is_paid),
           'paid_verified', count(*) filter (where f.is_verified),
           'unpaid', count(*) filter (where not f.is_paid and not f.is_cancelled),
           'cancelled', count(*) filter (where f.is_cancelled),
           'refunded', count(*) filter (where f.is_refunded),
           'from_messenger', count(*) filter (where f.is_messenger),
           'paid_amount_bdt', coalesce(sum(f.amount_bdt) filter (where f.is_paid), 0),
           'verified_amount_bdt', coalesce(sum(f.amount_bdt) filter (where f.is_verified), 0),
           'payments', count(*) filter (where f.is_paid),
           'payments_amount_bdt', coalesce(sum(f.amount_bdt) filter (where f.is_paid), 0))
  into v_totals
  from public.os_order_facts() f;

  v_hours := public.agent_order_stats_series('hour', 2, null, p_tz);
  v_days := public.agent_order_stats_series('day', 2, null, p_tz);
  v_weeks := public.agent_order_stats_series('week', 2, null, p_tz);
  v_months := public.agent_order_stats_series('month', 2, null, p_tz);

  return jsonb_build_object(
    'generated_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'timezone', p_tz,
    'totals', v_totals,
    'this_hour', v_hours -> 1,
    'last_hour', v_hours -> 0,
    'today', v_days -> 1,
    'yesterday', v_days -> 0,
    'this_week', v_weeks -> 1,
    'last_week', v_weeks -> 0,
    'this_month', v_months -> 1,
    'last_month', v_months -> 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Newest orders. What the customer wants and where, and whether it is paid:
--    never a name, a phone number, a Facebook link, a note or the preferences text.
-- ---------------------------------------------------------------------------
create or replace function public.agent_order_recent(p_limit int default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'ADMIN_VALIDATION: limit must be between 1 and 100.';
  end if;

  select jsonb_agg(to_jsonb(x) - 'sort_at' order by x.sort_at desc, x.id)
  into v_result
  from (
    select
      o.id,
      f.order_no,
      f.status,
      f.is_paid as paid,
      f.is_verified as paid_verified,
      f.is_refunded as refunded,
      o.cost as cost_bdt,
      case when f.is_paid then f.amount_bdt end as paid_amount_bdt,
      case when f.is_messenger then 'messenger' else 'website' end as source,
      o.category,
      o.division,
      o.district,
      o.area,
      o.rooms,
      o.max_budget as max_budget_bdt,
      to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
      to_char(f.paid_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as paid_at,
      o.created_at as sort_at
    from public.os_order_facts() f
    join public.orders o on o.id = f.order_id
    order by o.created_at desc, o.id
    limit p_limit
  ) x;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Access: the Edge Function's service role only.
-- ---------------------------------------------------------------------------
revoke all on function public.os_order_facts() from public, anon, authenticated;
revoke all on function public.os_zero() from public, anon, authenticated;
revoke all on function public.agent_order_stats_series(text, int, date, text) from public, anon, authenticated;
revoke all on function public.agent_order_stats_summary(text) from public, anon, authenticated;
revoke all on function public.agent_order_recent(int) from public, anon, authenticated;

grant execute on function public.os_order_facts() to service_role;
grant execute on function public.os_zero() to service_role;
grant execute on function public.agent_order_stats_series(text, int, date, text) to service_role;
grant execute on function public.agent_order_stats_summary(text) to service_role;
grant execute on function public.agent_order_recent(int) to service_role;

-- PostgREST must learn the new functions before the API calls them.
notify pgrst, 'reload schema';

commit;
