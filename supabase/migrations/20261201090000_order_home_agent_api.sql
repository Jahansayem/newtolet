-- Order Home API for the Muse AI agents (Messenger).
--
-- An agent collects a customer's rental requirements in Messenger and places the
-- same order the /orderhome website form creates in public.orders. The customer
-- has no website account, so the order carries its own name and phone. Payment is
-- optional: the agent may create a payment link under the order
-- (https://www.newtolet.com/pay/?c=<code>); when that link is paid the order is paid.
--
--   1. order_contacts: the customer's name and phone for an order that has no
--      website account. A table of its own, because public.orders rows that are
--      published to the job feed are readable by everyone.
--   2. co_mirror_legacy_order(): an agent order appears in Customer Orders with
--      that contact (source = messenger, created_via = ai_agent)
--   3. agent_create_home_order()        place an order
--   4. agent_home_order_payment_link()  create / return the order's payment link
--   5. agent_home_order_view() / agent_home_order_resolve() / agent_home_orders_by_phone()
--   6. payment_links_mark_order_paid trigger: paid link -> order leaves pending_payment
--
-- The supabase/functions/order-home Edge Function (service role) is the only caller.
--
-- Requires 20261116090000_customer_orders.sql, 20261118100000_order_eps_payment.sql
-- and 20261119090000_payment_links.sql. Idempotent.
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261201090000_order_home_agent_api.sql
-- Rollback: scripts/deploy/supabase-selfhost/rollback-order-home-agent-api.sql

begin;

do $$
begin
  if to_regclass('public.customer_orders') is null
     or to_regprocedure('public.co_mirror_legacy_order(uuid)') is null then
    raise exception 'Apply 20261116090000_customer_orders.sql first.';
  end if;
  if to_regprocedure('public.order_home_pricing()') is null then
    raise exception 'Apply 20261118100000_order_eps_payment.sql first.';
  end if;
  if to_regclass('public.payment_links') is null
     or to_regprocedure('public.payment_link_new_code()') is null then
    raise exception 'Apply 20261119090000_payment_links.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Contact for an order placed without a website account. One row per order.
--    Never readable by customers or the public: admins holding orders.manage
--    read it, the SQL functions below write it.
--    The foreign key is checked at commit, so the contact can be written just
--    before its order and the mirror trigger on public.orders already finds it.
-- ---------------------------------------------------------------------------
create table if not exists public.order_contacts (
  order_id uuid primary key references public.orders(id) on delete cascade deferrable initially deferred,
  customer_name text not null check (char_length(btrim(customer_name)) between 1 and 80),
  customer_phone text not null check (customer_phone ~ '^01[3-9][0-9]{8}$'),
  facebook_name text check (facebook_name is null or char_length(facebook_name) <= 120),
  facebook_thread_url text check (facebook_thread_url is null or char_length(facebook_thread_url) <= 500),
  source text not null default 'messenger' check (source in ('messenger')),
  created_by_label text not null check (char_length(btrim(created_by_label)) > 0),
  idempotency_key text,
  created_at timestamptz not null default now()
);

create unique index if not exists uq_order_contacts_idempotency
  on public.order_contacts (created_by_label, idempotency_key) where idempotency_key is not null;
create index if not exists idx_order_contacts_phone on public.order_contacts (customer_phone);

alter table public.order_contacts enable row level security;
revoke all on public.order_contacts from public, anon, authenticated;
grant all on public.order_contacts to service_role;
grant select on public.order_contacts to authenticated;

drop policy if exists order_contacts_admin_read on public.order_contacts;
create policy order_contacts_admin_read on public.order_contacts
  for select to authenticated
  using ((select public.admin_has_permission('orders.manage')));

-- ---------------------------------------------------------------------------
-- 2. Same function as 20261116090000 with the order_contacts row as a
--    fallback, so an order without a website account is mirrored too.
--    Website orders (no contact row) mirror exactly as before.
-- ---------------------------------------------------------------------------
create or replace function public.co_mirror_legacy_order(p_legacy_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  l jsonb;
  k jsonb;
  u public.users%rowtype;
  v_id uuid;
  v_status text;
  v_notes text;
  v_agent_label text;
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
  select to_jsonb(c) into k from public.order_contacts c where c.order_id = p_legacy_id;
  v_agent_label := nullif(btrim(coalesce(k ->> 'created_by_label', '')), '');

  v_status := case l ->> 'status' when 'completed' then 'COMPLETED' when 'cancelled' then 'CANCELLED' else 'PENDING' end;
  v_notes := left(nullif(concat_ws(E'\n',
    case when nullif(l ->> 'category', '') is not null then 'Category: ' || (l ->> 'category') end,
    nullif(l ->> 'additional_preferences', '')), ''), 2000);

  insert into public.customer_orders (
    order_no, type, status, created_via, created_by_label, source, customer_user_id, customer_name, customer_phone,
    facebook_name, facebook_thread_url,
    area, rooms, budget_max, move_in_date, requirement_notes, service_charge_bdt, legacy_order_id, created_at)
  values (
    '', 'HOUSE_SEARCH', v_status,
    case when v_agent_label is not null then 'ai_agent' else 'customer' end,
    coalesce(v_agent_label, 'website-form'),
    case when v_agent_label is not null then 'messenger' else 'website' end,
    u.id,
    coalesce(nullif(btrim(k ->> 'customer_name'), ''), nullif(btrim(u.full_name), ''), nullif(btrim(u.name), ''),
             nullif(btrim(u.email), ''), 'Website customer'),
    coalesce(public.co_try_phone(k ->> 'customer_phone'), public.co_try_phone(u.phone)),
    nullif(btrim(k ->> 'facebook_name'), ''),
    nullif(btrim(k ->> 'facebook_thread_url'), ''),
    left(nullif(concat_ws(', ', nullif(l ->> 'area', ''), nullif(l ->> 'sub_area', ''), nullif(l ->> 'district', '')), ''), 255),
    case when (l ->> 'rooms')::int between 0 and 50 then (l ->> 'rooms')::int end,
    case when (l ->> 'max_budget')::int >= 0 then (l ->> 'max_budget')::int end,
    (l ->> 'property_need_from')::date, v_notes,
    -- The charge the website showed this customer, not the Messenger constant.
    case when coalesce((l ->> 'cost')::int, 0) > 0 then (l ->> 'cost')::int else public.co_service_charge('HOUSE_SEARCH') end,
    p_legacy_id, coalesce((l ->> 'created_at')::timestamptz, now()))
  returning id into v_id;

  insert into public.customer_order_status_history (order_id, from_status, to_status, reason, actor_type, actor_label)
  values (v_id, null, v_status,
          case when v_agent_label is not null then 'Order placed by an AI agent on Messenger' else 'Order placed on the website' end,
          case when v_agent_label is not null then 'api_agent' else 'system' end,
          coalesce(v_agent_label, 'website-form'));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Small helpers for reading the request payload.
-- ---------------------------------------------------------------------------
create or replace function public.oh_text(p_payload jsonb, p_key text, p_max int)
returns text
language plpgsql
immutable
as $$
declare
  v text;
begin
  if p_payload -> p_key is null or jsonb_typeof(p_payload -> p_key) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_payload -> p_key) <> 'string' then
    raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: %s must be text.', p_key);
  end if;
  v := nullif(btrim(regexp_replace(p_payload ->> p_key, '\s+', ' ', 'g')), '');
  if char_length(v) > p_max then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_VALIDATION: %s is too long (%s characters at most).', p_key, p_max);
  end if;
  return v;
end;
$$;

-- Returns the stored spelling of an allowed value (matching ignores case), or null.
create or replace function public.oh_pick(p_payload jsonb, p_key text, p_allowed text[])
returns text
language plpgsql
immutable
as $$
declare
  v text := public.oh_text(p_payload, p_key, 60);
  v_match text;
begin
  if v is null then
    return null;
  end if;
  select a into v_match from unnest(p_allowed) a where lower(a) = lower(v) limit 1;
  if v_match is null then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_VALIDATION: %s must be one of: %s.', p_key, array_to_string(p_allowed, ', '));
  end if;
  return v_match;
end;
$$;

create or replace function public.oh_int(p_payload jsonb, p_key text, p_min int, p_max int)
returns int
language plpgsql
immutable
as $$
declare
  v numeric;
begin
  if p_payload -> p_key is null or jsonb_typeof(p_payload -> p_key) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_payload -> p_key) <> 'number' then
    raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: %s must be a whole number.', p_key);
  end if;
  v := (p_payload ->> p_key)::numeric;
  if v <> trunc(v) or v < p_min or v > p_max then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_VALIDATION: %s must be a whole number between %s and %s.', p_key, p_min, p_max);
  end if;
  return v::int;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reading an order: the row the API returns, by uuid or NT-YYYY-NNNN.
--    `order` is the orders row with its contact fields merged in.
-- ---------------------------------------------------------------------------
create or replace function public.agent_home_order_view(p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'order', to_jsonb(o) || coalesce(to_jsonb(k) - 'order_id' - 'created_at' - 'idempotency_key', '{}'::jsonb),
    'order_no', c.order_no,
    'paid', (o.status in ('pending', 'confirmed', 'completed')
             or exists (select 1 from public.payment_links p where p.customer_order_id = c.id and p.status = 'PAID')),
    'payment_link', (
      select jsonb_build_object('code', p.code, 'amount_bdt', p.amount_bdt, 'status', p.status,
                                'created_at', p.created_at, 'paid_at', p.paid_at)
      from public.payment_links p
      where p.customer_order_id = c.id
      order by (p.status = 'PAID') desc, (p.status = 'ACTIVE') desc, p.created_at desc
      limit 1))
  from public.orders o
  left join public.order_contacts k on k.order_id = o.id
  left join public.customer_orders c on c.legacy_order_id = o.id
  where o.id = p_order_id;
$$;

create or replace function public.agent_home_order_resolve(p_ref text)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ref text := btrim(coalesce(p_ref, ''));
  v_id uuid;
begin
  if v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select o.id into v_id from public.orders o where o.id = v_ref::uuid and o.archived_at is null;
  elsif v_ref ~* '^NT-[0-9]{4}-[0-9]+$' then
    select o.id into v_id
    from public.customer_orders c
    join public.orders o on o.id = c.legacy_order_id
    where c.order_no = upper(v_ref) and o.archived_at is null;
  end if;
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Order was not found.';
  end if;
  return v_id;
end;
$$;

create or replace function public.agent_home_orders_by_phone(p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_phone text := public.co_normalize_phone(p_phone);
begin
  return coalesce((
    select jsonb_agg(public.agent_home_order_view(s.id) order by s.created_at desc)
    from (
      select o.id, o.created_at
      from public.orders o
      where o.archived_at is null
        and (o.id in (select k.order_id from public.order_contacts k where k.customer_phone = v_phone)
             or o.user_id in (select u.id from public.users u where u.phone in (v_phone, '88' || v_phone, '+88' || v_phone)))
      order by o.created_at desc
      limit 20
    ) s), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Place an order. The payload is the flat object the Edge Function builds;
--    every value is checked again here. The price and the status are never read
--    from the payload.
-- ---------------------------------------------------------------------------
create or replace function public.agent_create_home_order(
  p_actor_label text,
  p_payload jsonb,
  p_idempotency_key text default null,
  p_confirm_duplicate boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text := nullif(btrim(coalesce(p_actor_label, '')), '');
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_allowed constant text[] := array[
    'customer_name', 'customer_phone', 'facebook_name', 'facebook_thread_url',
    'division', 'district', 'area', 'extra_locations', 'category', 'gender', 'rooms', 'bath_room',
    'move_in_date', 'max_budget', 'kitchen_facility', 'gas_facility', 'living_space', 'room_sharing',
    'floor_preference', 'lift_facility', 'parking_facility', 'notes'];
  v_binary constant text[] := array['Required', 'Not Required', 'No Preference'];
  v_k text;
  v_name text;
  v_phone text;
  v_division text;
  v_district text;
  v_area text;
  v_category text;
  v_gender text;
  v_rooms int;
  v_budget int;
  v_date_text text;
  v_date date;
  v_today date := (now() at time zone 'Asia/Dhaka')::date;
  v_extra jsonb := '[]'::jsonb;
  v_loc jsonb;
  v_loc_clean jsonb;
  v_prefs jsonb;
  v_primary jsonb;
  v_additional jsonb;
  v_notes text;
  v_user_ids uuid[];
  v_user_id uuid;
  v_dup uuid;
  v_id uuid;
begin
  if v_label is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: An actor label is required.';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The order must be a JSON object.';
  end if;
  if v_key is not null and char_length(v_key) > 200 then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Idempotency-Key is too long (200 characters at most).';
  end if;
  for v_k in select jsonb_object_keys(p_payload) loop
    if not (v_k = any (v_allowed)) then
      raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: %s is not a field an order accepts.', v_k);
    end if;
  end loop;

  -- A retried request returns the order it created the first time.
  if v_key is not null then
    select order_id into v_id from public.order_contacts where created_by_label = v_label and idempotency_key = v_key;
    if found then
      return public.agent_home_order_view(v_id) || jsonb_build_object('created', false);
    end if;
  end if;

  v_name := public.oh_text(p_payload, 'customer_name', 80);
  if v_name is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: customer_name is required.';
  end if;
  if public.oh_text(p_payload, 'customer_phone', 30) is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: customer_phone is required.';
  end if;
  v_phone := public.co_normalize_phone(p_payload ->> 'customer_phone');

  v_division := public.oh_pick(p_payload, 'division',
    array['Barishal', 'Chattogram', 'Dhaka', 'Khulna', 'Mymensingh', 'Rajshahi', 'Rangpur', 'Sylhet']);
  v_district := public.oh_text(p_payload, 'district', 100);
  v_area := public.oh_text(p_payload, 'area', 255);
  v_category := public.oh_pick(p_payload, 'category',
    array['Family', 'Bachelor', 'Office', 'Sublet', 'Hostel', 'Shop', 'Warehouse', 'Factory']);
  v_gender := public.oh_pick(p_payload, 'gender', array['Any', 'Male', 'Female']);
  v_rooms := public.oh_int(p_payload, 'rooms', 1, 50);
  v_budget := public.oh_int(p_payload, 'max_budget', 1, 10000000);
  v_date_text := public.oh_text(p_payload, 'move_in_date', 10);

  if v_division is null or v_district is null or v_area is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: division, district and area are required.';
  end if;
  if v_category is null or v_gender is null or v_rooms is null or v_budget is null or v_date_text is null then
    raise exception using errcode = 'P0001',
      message = 'ADMIN_VALIDATION: category, gender, rooms, move_in_date and max_budget are required.';
  end if;
  if v_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: move_in_date must be a date like 2026-12-31.';
  end if;
  begin
    v_date := v_date_text::date;
  exception when others then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: move_in_date is not a real date.';
  end;
  if v_date < v_today or v_date > v_today + 730 then
    raise exception using errcode = 'P0001',
      message = 'ADMIN_VALIDATION: move_in_date must be today or later, and within the next two years.';
  end if;

  -- Other areas the customer would also accept (the form's "add another location").
  if p_payload -> 'extra_locations' is not null and jsonb_typeof(p_payload -> 'extra_locations') <> 'null' then
    if jsonb_typeof(p_payload -> 'extra_locations') <> 'array' or jsonb_array_length(p_payload -> 'extra_locations') > 5 then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: extra_locations must be a list of at most 5 locations.';
    end if;
    for v_loc in select * from jsonb_array_elements(p_payload -> 'extra_locations') loop
      if jsonb_typeof(v_loc) <> 'object' then
        raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Each extra location must be an object.';
      end if;
      v_loc_clean := jsonb_strip_nulls(jsonb_build_object(
        'division', public.oh_pick(v_loc, 'division',
          array['Barishal', 'Chattogram', 'Dhaka', 'Khulna', 'Mymensingh', 'Rajshahi', 'Rangpur', 'Sylhet']),
        'district', public.oh_text(v_loc, 'district', 100),
        'area', public.oh_text(v_loc, 'area', 255)));
      if v_loc_clean ->> 'area' is null and v_loc_clean ->> 'district' is null then
        raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Each extra location needs a district or an area.';
      end if;
      v_extra := v_extra || jsonb_build_array(v_loc_clean);
    end loop;
  end if;

  -- Same JSON the website form stores (src/utils/orderPreferences.js), so the
  -- admin panel and "My orders" read it the same way.
  v_primary := jsonb_strip_nulls(jsonb_build_object(
    'gender', v_gender,
    'bathRoom', public.oh_pick(p_payload, 'bath_room', array['1', '2', '3', '4', '5+'])));
  v_additional := jsonb_strip_nulls(jsonb_build_object(
    'kitchenFacility', public.oh_pick(p_payload, 'kitchen_facility', array['Attached', 'Shared', 'No Preference']),
    'gasFacility', public.oh_pick(p_payload, 'gas_facility', array['Pipeline', 'Cylinder', 'No Preference']),
    'livingSpace', public.oh_pick(p_payload, 'living_space', array['Separate', 'Shared', 'No Preference']),
    'roomSharing', public.oh_pick(p_payload, 'room_sharing', array['Private', 'Shared', 'No Preference']),
    'floorPreference', public.oh_pick(p_payload, 'floor_preference',
      array['Ground Floor', 'Lower Floor', 'Middle Floor', 'Upper Floor', 'No Preference']),
    'liftFacility', public.oh_pick(p_payload, 'lift_facility', v_binary),
    'parkingFacility', public.oh_pick(p_payload, 'parking_facility', v_binary)));
  v_notes := public.oh_text(p_payload, 'notes', 1000);

  v_prefs := jsonb_build_object('version', 'order_preferences_v1', 'primaryRequirements', v_primary);
  if jsonb_array_length(v_extra) > 0 then
    v_prefs := v_prefs || jsonb_build_object('extraLocations', v_extra);
  end if;
  if v_additional <> '{}'::jsonb then
    v_prefs := v_prefs || jsonb_build_object('additionalRequirements', v_additional);
  end if;
  if v_notes is not null then
    v_prefs := v_prefs || jsonb_build_object('notes', v_notes);
  end if;

  -- The same customer asking for the same area twice is almost always a repeat.
  if not coalesce(p_confirm_duplicate, false) then
    select o.id into v_dup
    from public.orders o
    join public.order_contacts k on k.order_id = o.id
    where k.customer_phone = v_phone
      and o.archived_at is null
      and o.status in ('pending_payment', 'pending', 'confirmed')
      and lower(btrim(o.area)) = lower(v_area)
      and lower(btrim(o.district)) = lower(v_district)
    order by o.created_at desc
    limit 1;
    if found then
      raise exception using errcode = 'P0001',
        message = 'ADMIN_CONFLICT: This customer already has an open order for the same area.',
        hint = 'duplicate_of=' || v_dup::text;
    end if;
  end if;

  -- A website account with this phone owns the order too, so the customer sees
  -- it under "My orders". Two accounts with one phone: link neither.
  select array_agg(s.id) into v_user_ids
  from (select u.id from public.users u
        where u.phone in (v_phone, '88' || v_phone, '+88' || v_phone) limit 2) s;
  if coalesce(array_length(v_user_ids, 1), 0) = 1 then
    v_user_id := v_user_ids[1];
  end if;

  -- Contact first (its foreign key is checked at commit), so the mirror trigger
  -- that fires on the orders insert finds the customer's name and phone.
  v_id := gen_random_uuid();
  begin
    insert into public.order_contacts (order_id, customer_name, customer_phone, facebook_name, facebook_thread_url,
                                       source, created_by_label, idempotency_key)
    values (v_id, v_name, v_phone,
            public.oh_text(p_payload, 'facebook_name', 120), public.oh_text(p_payload, 'facebook_thread_url', 500),
            'messenger', v_label, v_key);
  exception when unique_violation then
    -- Two requests with the same Idempotency-Key at the same moment.
    select order_id into v_id from public.order_contacts where created_by_label = v_label and idempotency_key = v_key;
    if not found then
      raise;
    end if;
    return public.agent_home_order_view(v_id) || jsonb_build_object('created', false);
  end;

  insert into public.orders (
    id, user_id, division, district, area, category, rooms, property_need_from, max_budget, additional_preferences,
    package, cost, status)
  values (
    v_id, v_user_id, v_division, v_district, v_area, v_category, v_rooms, v_date, v_budget, v_prefs::text,
    '7_days', (public.order_home_pricing() ->> 'payable_bdt')::int, 'pending_payment');

  return public.agent_home_order_view(v_id) || jsonb_build_object('created', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The order's payment link. The amount is the order's stored cost; the
--    caller cannot choose it. Asking twice returns the link that is still
--    active, so the customer is not texted a second link.
-- ---------------------------------------------------------------------------
create or replace function public.agent_home_order_payment_link(p_actor_label text, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text := nullif(btrim(coalesce(p_actor_label, '')), '');
  v_order public.orders%rowtype;
  v_co public.customer_orders%rowtype;
  v_co_id uuid;
  v_amount int;
  v_link_id uuid;
  v_created boolean := false;
  v_sms boolean := false;
begin
  if v_label is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: An actor label is required.';
  end if;
  select * into v_order from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Order was not found.';
  end if;
  if v_order.status <> 'pending_payment' then
    raise exception using errcode = 'P0001',
      message = case when v_order.status = 'cancelled'
        then 'ADMIN_CONFLICT: This order is cancelled, so it cannot take a payment.'
        else 'ADMIN_CONFLICT: This order is already paid.' end;
  end if;

  v_co_id := public.co_mirror_legacy_order(v_order.id);
  select * into v_co from public.customer_orders where id = v_co_id and deleted_at is null;
  if not found then
    raise exception using errcode = 'P0001',
      message = 'ADMIN_CONFLICT: This order has no customer contact, so a payment link cannot be made for it.';
  end if;
  if v_co.status in ('COMPLETED', 'REFUNDED', 'CANCELLED', 'SELF_SERVICE', 'REFUND_REQUESTED') then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_CONFLICT: A payment link cannot be attached to a %s order.', v_co.status);
  end if;
  if exists (select 1 from public.payment_links where customer_order_id = v_co.id and status = 'PAID') then
    raise exception using errcode = 'P0001', message = 'ADMIN_CONFLICT: This order is already paid.';
  end if;

  v_amount := case when coalesce(v_order.cost, 0) > 0 then v_order.cost
                   else (public.order_home_pricing() ->> 'payable_bdt')::int end;

  select id into v_link_id
  from public.payment_links
  where customer_order_id = v_co.id and status = 'ACTIVE' and amount_bdt = v_amount
  order by created_at desc
  limit 1;

  if v_link_id is null then
    insert into public.payment_links (code, amount_bdt, purpose, customer_name, customer_phone,
                                      customer_order_id, created_by, created_by_label)
    values (public.payment_link_new_code(), v_amount, 'Order Home service fee',
            left(v_co.customer_name, 80), v_co.customer_phone,
            v_co.id, null, v_label)
    returning id into v_link_id;
    v_created := true;
  end if;

  -- The link text is queued by a trigger where the SMS queue is installed.
  if to_regclass('public.sms_outbox') is not null then
    execute 'select exists (select 1 from public.sms_outbox where event_key = $1)'
      into v_sms using 'payment-link:' || v_link_id::text;
  end if;

  return public.agent_home_order_view(v_order.id)
    || jsonb_build_object('link_created', v_created, 'sms_queued', v_sms);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. A paid link pays the order: pending_payment -> pending, the same state the
--    website's own EPS payment leaves an order in (mark_order_paid_from_gateway).
--    A problem here must never undo a real payment.
-- ---------------------------------------------------------------------------
create or replace function public.payment_links_mark_order_paid()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'PAID' and old.status is distinct from 'PAID' and new.customer_order_id is not null then
    update public.orders o
    set status = 'pending', updated_at = now()
    from public.customer_orders c
    where c.id = new.customer_order_id
      and o.id = c.legacy_order_id
      and o.status = 'pending_payment'
      and new.amount_bdt >= coalesce(o.cost, 0);
  end if;
  return new;
exception when others then
  raise warning 'payment_links_mark_order_paid failed for link %: %', new.id, sqlerrm;
  return new;
end;
$$;

drop trigger if exists trg_payment_links_mark_order_paid on public.payment_links;
create trigger trg_payment_links_mark_order_paid
  after update of status on public.payment_links
  for each row execute function public.payment_links_mark_order_paid();

-- ---------------------------------------------------------------------------
-- 8. Access: the Edge Function's service role only.
-- ---------------------------------------------------------------------------
revoke all on function public.payment_links_mark_order_paid() from public, anon, authenticated;
revoke all on function public.oh_text(jsonb, text, int) from public, anon, authenticated;
revoke all on function public.oh_pick(jsonb, text, text[]) from public, anon, authenticated;
revoke all on function public.oh_int(jsonb, text, int, int) from public, anon, authenticated;
revoke all on function public.agent_home_order_view(uuid) from public, anon, authenticated;
revoke all on function public.agent_home_order_resolve(text) from public, anon, authenticated;
revoke all on function public.agent_home_orders_by_phone(text) from public, anon, authenticated;
revoke all on function public.agent_create_home_order(text, jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.agent_home_order_payment_link(text, uuid) from public, anon, authenticated;

grant execute on function public.oh_text(jsonb, text, int) to service_role;
grant execute on function public.oh_pick(jsonb, text, text[]) to service_role;
grant execute on function public.oh_int(jsonb, text, int, int) to service_role;
grant execute on function public.agent_home_order_view(uuid) to service_role;
grant execute on function public.agent_home_order_resolve(text) to service_role;
grant execute on function public.agent_home_orders_by_phone(text) to service_role;
grant execute on function public.agent_create_home_order(text, jsonb, text, boolean) to service_role;
grant execute on function public.agent_home_order_payment_link(text, uuid) to service_role;

-- PostgREST must learn the new table and functions before the API or the admin tab use them.
notify pgrst, 'reload schema';

commit;
