-- Listing Stats API: read-only numbers about public.properties for the owner's
-- personal dashboard (LifeOS). How many listings were created, approved,
-- rejected, edited, deactivated, deleted and expired per day and per hour,
-- the current totals, and the newest listings.
--
--   1. ls_listing_events()         one row per dated thing that happened to a listing
--   2. ls_listing_zero() / ls_listing_counts() / ls_check_tz()   helpers
--   3. agent_listing_stats_summary()  totals now, today, this hour
--   4. agent_listing_stats_daily()    one row per calendar day
--   5. agent_listing_stats_hourly()   one row per hour
--   6. agent_listing_recent()         newest listings, public fields only
--
-- Nothing here writes. No table, index or policy is added. The
-- supabase/functions/listing-stats Edge Function (service role) is the only caller.
--
-- What the numbers can and cannot say (there is no listing history table):
--   * approved / rejected use reviewed_at, which holds the latest review only.
--     A listing reviewed twice is counted once, at the later time.
--   * a listing its owner deleted outright is gone and no longer counted anywhere.
--   * updated uses updated_at, which the application sets. An edit that did not
--     set it is not counted.
--   * properties.created_at / updated_at are "timestamp without time zone" holding UTC.
--
-- Requires 20261025090000 (deleted_at), 20261114120000 (expires_at),
-- 20261118120000 (availability_status), 20261204090000 (search_district) and
-- 20261116090000 (co_rate_limit_hit, used by the Edge Function). Idempotent.
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261207090000_listing_stats_api.sql
-- Rollback: scripts/deploy/supabase-selfhost/rollback-listing-stats-api.sql

begin;

do $$
declare
  v_missing text;
begin
  select string_agg(c, ', ') into v_missing
  from unnest(array['deleted_at', 'reviewed_at', 'deactivated_at', 'expires_at', 'availability_status', 'search_district']) c
  where not exists (
    select 1 from pg_attribute
    where attrelid = 'public.properties'::regclass and attname = c and not attisdropped);
  if v_missing is not null then
    raise exception 'public.properties has no column(s) %: apply the earlier listing migrations first.', v_missing;
  end if;
  if to_regprocedure('public.co_rate_limit_hit(text, integer)') is null then
    raise exception 'Apply 20261116090000_customer_orders.sql first (co_rate_limit_hit).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. One row per dated thing that happened to a listing inside [p_from, p_to).
--    The kinds are the keys of every count object the API returns.
-- ---------------------------------------------------------------------------
create or replace function public.ls_listing_events(p_from timestamptz, p_to timestamptz)
returns table (kind text, happened_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select e.kind, e.happened_at
  from public.properties p
  cross join lateral (values
    ('created', p.created_at at time zone 'UTC'),
    -- Created then and still waiting for review now.
    ('pending_now', case when p.status = 'pending' and p.deleted_at is null then p.created_at at time zone 'UTC' end),
    ('approved', case when p.status = 'approved' then p.reviewed_at end),
    ('rejected', case when p.status = 'rejected' then p.reviewed_at end),
    -- The minute keeps the insert itself from counting as an edit.
    ('updated', case when p.updated_at > p.created_at + interval '1 minute' then p.updated_at at time zone 'UTC' end),
    ('deactivated', case when coalesce(p.is_active, true) = false then p.deactivated_at end),
    ('deleted', p.deleted_at),
    ('expired', case when p.deleted_at is null then p.expires_at end)
  ) as e(kind, happened_at)
  where e.happened_at >= p_from and e.happened_at < p_to;
$$;

create or replace function public.ls_listing_zero()
returns jsonb
language sql
immutable
set search_path = public
as $$
  select '{"created":0,"pending_now":0,"approved":0,"rejected":0,"updated":0,"deactivated":0,"deleted":0,"expired":0}'::jsonb;
$$;

-- The count object for one window.
create or replace function public.ls_listing_counts(p_from timestamptz, p_to timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.ls_listing_zero() || coalesce(
    (select jsonb_object_agg(x.kind, x.n)
     from (select e.kind, count(*) as n from public.ls_listing_events(p_from, p_to) e group by e.kind) x),
    '{}'::jsonb);
$$;

create or replace function public.ls_check_tz(p_tz text)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then
    raise exception 'ADMIN_VALIDATION: tz is not a known time zone (for example Asia/Dhaka or UTC).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Summary: totals as of now, plus today and the current hour in p_tz.
-- ---------------------------------------------------------------------------
create or replace function public.agent_listing_stats_summary(p_tz text default 'Asia/Dhaka')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_today date;
  v_day_start timestamptz;
  v_hour_start timestamptz;
  v_totals jsonb;
  v_created jsonb;
  v_categories jsonb;
  v_districts jsonb;
begin
  perform public.ls_check_tz(p_tz);
  v_today := (v_now at time zone p_tz)::date;
  v_day_start := v_today::timestamp at time zone p_tz;
  v_hour_start := date_trunc('hour', v_now, p_tz);

  select
    jsonb_build_object(
      'live', count(*) filter (where p.deleted_at is null),
      'approved', count(*) filter (where p.deleted_at is null and p.status = 'approved'),
      'pending', count(*) filter (where p.deleted_at is null and p.status = 'pending'),
      'rejected', count(*) filter (where p.deleted_at is null and p.status = 'rejected'),
      'public', count(*) filter (where pub.is_public),
      'inactive', count(*) filter (where p.deleted_at is null and coalesce(p.is_active, true) = false),
      'expired', count(*) filter (where pub.is_public and p.expires_at <= v_now),
      'rented', count(*) filter (where pub.is_public and p.availability_status = 'rented'),
      'featured', count(*) filter (where pub.is_public and coalesce(p.is_featured, false)),
      'pinned', count(*) filter (where pub.is_public and p.pinned_until > v_now),
      'deleted', count(*) filter (where p.deleted_at is not null)),
    jsonb_build_object(
      'this_hour', count(*) filter (where c.at >= v_hour_start),
      'today', count(*) filter (where c.at >= v_day_start),
      'yesterday', count(*) filter (where c.at >= ((v_today - 1)::timestamp at time zone p_tz) and c.at < v_day_start),
      'last_24h', count(*) filter (where c.at >= v_now - interval '24 hours'),
      'last_7d', count(*) filter (where c.at >= v_now - interval '7 days'),
      'last_30d', count(*) filter (where c.at >= v_now - interval '30 days'))
  into v_totals, v_created
  from public.properties p
  cross join lateral (select p.created_at at time zone 'UTC' as at) c
  cross join lateral (
    select coalesce(p.status = 'approved', false) and coalesce(p.is_active, true) and p.deleted_at is null as is_public
  ) pub;

  select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n) order by x.n desc, x.name), '[]'::jsonb)
  into v_categories
  from (
    select coalesce(nullif(btrim(p.category), ''), 'Unknown') as name, count(*) as n
    from public.properties p
    where (p.created_at at time zone 'UTC') >= v_day_start
    group by 1
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n) order by x.n desc, x.name), '[]'::jsonb)
  into v_districts
  from (
    select coalesce(nullif(btrim(p.search_district), ''), nullif(btrim(p.state_district), ''), 'Unknown') as name, count(*) as n
    from public.properties p
    where (p.created_at at time zone 'UTC') >= v_day_start
    group by 1
    order by n desc, name
    limit 20
  ) x;

  return jsonb_build_object(
    'generated_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'timezone', p_tz,
    'today_date', to_char(v_today, 'YYYY-MM-DD'),
    'totals', v_totals,
    'created', v_created,
    'today', public.ls_listing_counts(v_day_start, v_day_start + interval '1 day'),
    'this_hour', public.ls_listing_counts(v_hour_start, v_hour_start + interval '1 hour'),
    'created_today_by_category', v_categories,
    'created_today_by_district', v_districts);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Daily: one object per calendar day of p_tz from p_from to p_to, both
--    included. Days on which nothing happened are present with zeros.
-- ---------------------------------------------------------------------------
create or replace function public.agent_listing_stats_daily(p_from date, p_to date, p_tz text default 'Asia/Dhaka')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_result jsonb;
begin
  perform public.ls_check_tz(p_tz);
  if p_from is null or p_to is null then
    raise exception 'ADMIN_VALIDATION: from and to are required.';
  end if;
  if p_to < p_from then
    raise exception 'ADMIN_VALIDATION: to must not be before from.';
  end if;
  if p_to - p_from > 365 then
    raise exception 'ADMIN_VALIDATION: the range may cover at most 366 days.';
  end if;
  v_start := p_from::timestamp at time zone p_tz;
  v_end := (p_to + 1)::timestamp at time zone p_tz;

  select jsonb_agg(
           public.ls_listing_zero() || coalesce(c.counts, '{}'::jsonb) || jsonb_build_object('date', to_char(s.d, 'YYYY-MM-DD'))
           order by s.d)
  into v_result
  from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as s(d)
  left join (
    select x.bucket, jsonb_object_agg(x.kind, x.n) as counts
    from (
      select (e.happened_at at time zone p_tz)::date as bucket, e.kind, count(*) as n
      from public.ls_listing_events(v_start, v_end) e
      group by 1, 2
    ) x
    group by x.bucket
  ) c on c.bucket = s.d::date;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Hourly: one object per clock hour of p_tz, from the hour holding p_from to
--    the hour holding p_to. Hours in which nothing happened are present with zeros.
-- ---------------------------------------------------------------------------
create or replace function public.agent_listing_stats_hourly(p_from timestamptz, p_to timestamptz, p_tz text default 'Asia/Dhaka')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_start timestamptz;
  v_last timestamptz;
  v_result jsonb;
begin
  perform public.ls_check_tz(p_tz);
  if p_from is null or p_to is null then
    raise exception 'ADMIN_VALIDATION: from and to are required.';
  end if;
  if p_to < p_from then
    raise exception 'ADMIN_VALIDATION: to must not be before from.';
  end if;
  if p_to - p_from > interval '14 days' then
    raise exception 'ADMIN_VALIDATION: the range may cover at most 14 days.';
  end if;
  v_start := date_trunc('hour', p_from, p_tz);
  v_last := date_trunc('hour', p_to, p_tz);

  select jsonb_agg(
           public.ls_listing_zero() || coalesce(c.counts, '{}'::jsonb) || jsonb_build_object(
             'hour', to_char(s.h at time zone p_tz, 'YYYY-MM-DD"T"HH24:MI'),
             'hour_utc', to_char(s.h at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
           order by s.h)
  into v_result
  from generate_series(v_start, v_last, interval '1 hour') as s(h)
  left join (
    select x.bucket, jsonb_object_agg(x.kind, x.n) as counts
    from (
      select date_trunc('hour', e.happened_at, p_tz) as bucket, e.kind, count(*) as n
      from public.ls_listing_events(v_start, v_last + interval '1 hour') e
      group by 1, 2
    ) x
    group by x.bucket
  ) c on c.bucket = s.h;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Newest listings. Only columns the public listing page already shows:
--    never the contact number, the owner, or a moderation note.
-- ---------------------------------------------------------------------------
create or replace function public.agent_listing_recent(p_since timestamptz default null, p_limit int default 20)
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
      p.id,
      p.property_id_number as number,
      p.category,
      p.property_type,
      coalesce(nullif(btrim(p.search_district), ''), p.state_district) as district,
      p.area,
      p.rent_amount_bdt as rent_bdt,
      p.is_rent_negotiable as rent_negotiable,
      p.status,
      p.availability_status as availability,
      (coalesce(p.status = 'approved', false) and coalesce(p.is_active, true)) as is_public,
      coalesce(p.is_featured, false) as is_featured,
      to_char(p.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
      to_char(p.reviewed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as reviewed_at,
      to_char(p.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at,
      p.created_at as sort_at
    from public.properties p
    where p.deleted_at is null
      and (p_since is null or (p.created_at at time zone 'UTC') > p_since)
    order by p.created_at desc nulls last, p.id
    limit p_limit
  ) x;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Access: the Edge Function's service role only.
-- ---------------------------------------------------------------------------
revoke all on function public.ls_listing_events(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.ls_listing_zero() from public, anon, authenticated;
revoke all on function public.ls_listing_counts(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.ls_check_tz(text) from public, anon, authenticated;
revoke all on function public.agent_listing_stats_summary(text) from public, anon, authenticated;
revoke all on function public.agent_listing_stats_daily(date, date, text) from public, anon, authenticated;
revoke all on function public.agent_listing_stats_hourly(timestamptz, timestamptz, text) from public, anon, authenticated;
revoke all on function public.agent_listing_recent(timestamptz, int) from public, anon, authenticated;

grant execute on function public.ls_listing_events(timestamptz, timestamptz) to service_role;
grant execute on function public.ls_listing_zero() to service_role;
grant execute on function public.ls_listing_counts(timestamptz, timestamptz) to service_role;
grant execute on function public.ls_check_tz(text) to service_role;
grant execute on function public.agent_listing_stats_summary(text) to service_role;
grant execute on function public.agent_listing_stats_daily(date, date, text) to service_role;
grant execute on function public.agent_listing_stats_hourly(timestamptz, timestamptz, text) to service_role;
grant execute on function public.agent_listing_recent(timestamptz, int) to service_role;

-- PostgREST must learn the new functions before the API calls them.
notify pgrst, 'reload schema';

commit;
