-- Field agents, phase 1 of prd-field-agents.md: accounts, KYC and admin control.
--
-- A field agent is a human who collects listings and serves paid customers for
-- commission. This is NOT users.role = 'agent' (the default for every signup) and
-- NOT the Muse AI "agents" of the order-home API; everything here is named
-- field_agent to keep the three apart.
--
--   1. permissions agents.view / agents.manage
--   2. field_agents                 one row per applicant (one per user, NID, phone, payout number)
--   3. field_agent_areas            districts / sub-districts the agent works in
--   4. field_agent_events           history of every status change, strike and freeze
--   5. field_agent_phone_otps       SMS code that proves the agent owns the phone number
--   6. agent functions              request / verify OTP, apply, read own profile
--   7. field_agents_admin           the list the admin section reads
--   8. admin functions              review KYC, suspend, reinstate, ban, freeze, strike, counts
--
-- Later phases add listings, leads, the commission ledger, payouts and the automatic
-- trust score. trust_score and strikes already live here so those phases only write them.
--
-- KYC images go to the existing private id-documents bucket under the agent's own
-- folder (<auth uid>/...), which the 20261024120000 storage policies already restrict to
-- the owner and admins.
--
-- Requires 20261025090000_admin_roles_audit_rpcs.sql, 20261116090000_customer_orders.sql
-- (co_normalize_phone, co_admin_label) and 20261130090000_sms_outbox.sql.
-- Idempotent. Rollback: scripts/deploy/supabase-selfhost/rollback-field-agents.sql
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261210090000_field_agents.sql
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.

begin;

-- ---------------------------------------------------------------------------
-- 1. Permissions. Keep identical to ROLE_PERMISSIONS in src/lib/adminPermissions.js.
-- ---------------------------------------------------------------------------
insert into public.admin_role_permissions (role, permission) values
  ('super_admin', 'agents.view'), ('super_admin', 'agents.manage'),
  ('moderator', 'agents.view'), ('moderator', 'agents.manage'),
  ('finance', 'agents.view'),
  ('support', 'agents.view')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. The agent
-- ---------------------------------------------------------------------------
create table if not exists public.field_agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  -- Shown to the agent as their referral code.
  agent_code text not null unique check (agent_code ~ '^A[A-Z2-9]{6}$'),
  full_name text not null check (char_length(btrim(full_name)) between 3 and 80),
  phone text not null unique check (phone ~ '^01[3-9][0-9]{8}$'),
  phone_verified_at timestamptz not null,
  -- Bangladeshi NID: 10 (smart card), 13 or 17 digits. One NID, one agent.
  nid_number text not null unique check (nid_number ~ '^([0-9]{10}|[0-9]{13}|[0-9]{17})$'),
  nid_front_path text not null,
  nid_back_path text,
  selfie_path text not null,
  payout_method text not null check (payout_method in ('bkash', 'nagad')),
  -- One payout number, one agent: stops one person collecting through several accounts.
  payout_number text not null unique check (payout_number ~ '^01[3-9][0-9]{8}$'),
  -- Set once, on the first application; never changed afterwards.
  referred_by uuid references public.field_agents(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'suspended', 'banned')),
  status_reason text,
  -- null on a suspended agent means "until an admin reinstates".
  suspended_until timestamptz,
  balance_frozen boolean not null default false,
  freeze_reason text,
  trust_score int not null default 100 check (trust_score between 0 and 100),
  strikes int not null default 0 check (strikes >= 0),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.users(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (referred_by is null or referred_by <> id)
);

create index if not exists idx_field_agents_status_submitted on public.field_agents (status, submitted_at desc);
create index if not exists idx_field_agents_referred_by on public.field_agents (referred_by) where referred_by is not null;

drop trigger if exists trg_field_agents_set_updated_at on public.field_agents;
create trigger trg_field_agents_set_updated_at
  before update on public.field_agents
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Working areas. upazila = '' means the whole district.
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_areas (
  agent_id uuid not null references public.field_agents(id) on delete cascade,
  district text not null check (char_length(district) between 2 and 60),
  upazila text not null default '' check (char_length(upazila) <= 60),
  created_at timestamptz not null default now(),
  primary key (agent_id, district, upazila)
);

create index if not exists idx_field_agent_areas_place on public.field_agent_areas (district, upazila);

-- ---------------------------------------------------------------------------
-- 4. History
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_events (
  id bigint generated always as identity primary key,
  agent_id uuid not null references public.field_agents(id) on delete cascade,
  kind text not null check (kind in (
    'applied', 'reapplied', 'approved', 'rejected', 'suspended', 'reinstated', 'banned',
    'frozen', 'unfrozen', 'strike', 'suspension_expired')),
  reason text,
  actor_id uuid references public.users(id) on delete set null,
  -- 'Agent', 'System' or the admin's name at the time.
  actor_label text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_field_agent_events_agent on public.field_agent_events (agent_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 5. Phone proof. One open code per user; the code itself is never stored.
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_phone_otps (
  user_id uuid primary key references public.users(id) on delete cascade,
  phone text not null check (phone ~ '^01[3-9][0-9]{8}$'),
  code_hash text not null,
  expires_at timestamptz not null,
  failed_attempts int not null default 0,
  -- Sends are limited per rolling day to keep SMS cost bounded.
  sends_today int not null default 1,
  sends_day date not null default current_date,
  last_sent_at timestamptz not null default now(),
  verified_at timestamptz
);

-- ---------------------------------------------------------------------------
-- Access. Agents never read these tables directly: get_my_field_agent() returns
-- their own row. Admins holding agents.view may read; every write is a function.
-- ---------------------------------------------------------------------------
alter table public.field_agents enable row level security;
alter table public.field_agent_areas enable row level security;
alter table public.field_agent_events enable row level security;
alter table public.field_agent_phone_otps enable row level security;

revoke all on public.field_agents, public.field_agent_areas, public.field_agent_events, public.field_agent_phone_otps
  from public, anon, authenticated;
grant all on public.field_agents, public.field_agent_areas, public.field_agent_events, public.field_agent_phone_otps
  to service_role;
grant select on public.field_agents, public.field_agent_areas, public.field_agent_events to authenticated;

drop policy if exists field_agents_admin_read on public.field_agents;
create policy field_agents_admin_read on public.field_agents
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

drop policy if exists field_agent_areas_admin_read on public.field_agent_areas;
create policy field_agent_areas_admin_read on public.field_agent_areas
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

drop policy if exists field_agent_events_admin_read on public.field_agent_events;
create policy field_agent_events_admin_read on public.field_agent_events
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

-- ---------------------------------------------------------------------------
-- 6. Agent functions. Errors are 'FIELD_AGENT_<CODE>: english text'; the portal
--    shows its own Bangla text per code (src/lib/fieldAgents.js).
-- ---------------------------------------------------------------------------
-- 'A' + 6 characters from an alphabet without look-alikes (no 0/O, 1/I/L).
create or replace function public.field_agent_new_code()
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_code text;
  i int;
begin
  loop
    v_bytes := uuid_send(gen_random_uuid());
    v_code := 'A';
    for i in 0..5 loop
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % length(v_alphabet)) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.field_agents where agent_code = v_code);
  end loop;
  return v_code;
end;
$$;

create or replace function public.field_agent_otp_hash(p_user_id uuid, p_code text)
returns text
language sql
stable
as $$
  select encode(sha256(convert_to(p_user_id::text || ':' || coalesce(p_code, ''), 'UTF8')), 'hex');
$$;

create or replace function public.field_agent_try_phone(p_phone text)
returns text
language plpgsql
immutable
as $$
declare
  v text := regexp_replace(regexp_replace(coalesce(p_phone, ''), '[\s\-()]', '', 'g'), '^(\+?88)', '');
begin
  if v !~ '^01[3-9][0-9]{8}$' then
    raise exception using errcode = 'P0001',
      message = 'FIELD_AGENT_PHONE_INVALID: Enter a Bangladeshi mobile number (01XXXXXXXXX).';
  end if;
  return v;
end;
$$;

create or replace function public.field_agent_log_event(
  p_agent_id uuid, p_kind text, p_reason text, p_actor_id uuid, p_actor_label text, p_data jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.field_agent_events (agent_id, kind, reason, actor_id, actor_label, data)
  values (p_agent_id, p_kind, nullif(btrim(coalesce(p_reason, '')), ''), p_actor_id, p_actor_label, coalesce(p_data, '{}'::jsonb));
$$;

-- Texts a 6-digit code to the number. 60 seconds between sends, 5 sends a day,
-- 10 minutes to use it.
create or replace function public.field_agent_request_phone_otp(p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_phone text;
  v_row public.field_agent_phone_otps%rowtype;
  v_code text;
  v_sends int := 1;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOGIN_REQUIRED: Please log in first.';
  end if;
  v_phone := public.field_agent_try_phone(p_phone);

  if exists (select 1 from public.field_agents a where a.phone = v_phone and a.user_id <> v_uid) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PHONE_TAKEN: This phone number is already used by another agent.';
  end if;
  if exists (select 1 from public.field_agents a where a.user_id = v_uid and a.status not in ('pending', 'rejected')) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOCKED: The phone number of a reviewed agent cannot be changed here.';
  end if;

  select * into v_row from public.field_agent_phone_otps where user_id = v_uid for update;
  if found then
    if v_row.last_sent_at > now() - interval '60 seconds' then
      raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_WAIT: Wait a minute before asking for another code.';
    end if;
    v_sends := case when v_row.sends_day = current_date then v_row.sends_today + 1 else 1 end;
    if v_sends > 5 then
      raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_LIMIT: Too many codes today. Try again tomorrow.';
    end if;
  end if;

  v_code := lpad(((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 7))::bit(28)::int) % 1000000)::text, 6, '0');

  insert into public.field_agent_phone_otps (user_id, phone, code_hash, expires_at, failed_attempts, sends_today, sends_day, last_sent_at, verified_at)
  values (v_uid, v_phone, public.field_agent_otp_hash(v_uid, v_code), now() + interval '10 minutes', 0, v_sends, current_date, now(), null)
  on conflict (user_id) do update
    set phone = excluded.phone, code_hash = excluded.code_hash, expires_at = excluded.expires_at,
        failed_attempts = 0, sends_today = excluded.sends_today, sends_day = excluded.sends_day,
        last_sent_at = excluded.last_sent_at, verified_at = null;

  -- The outbox is service-role only, so the code is readable by the SMS worker and nobody else.
  insert into public.sms_outbox (event_key, phone, template, payload)
  values (format('agent-otp:%s:%s', v_uid, floor(extract(epoch from clock_timestamp()))::bigint), v_phone, 'agent_phone_otp',
          jsonb_build_object('code', v_code));

  return jsonb_build_object('phone', v_phone, 'expires_in_seconds', 600, 'resend_in_seconds', 60);
end;
$$;

-- Five wrong tries burn the code; the agent then asks for a new one.
create or replace function public.field_agent_verify_phone_otp(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.field_agent_phone_otps%rowtype;
  v_code text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOGIN_REQUIRED: Please log in first.';
  end if;
  select * into v_row from public.field_agent_phone_otps where user_id = v_uid for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_MISSING: Ask for a code first.';
  end if;
  if v_row.verified_at is not null then
    return jsonb_build_object('phone', v_row.phone, 'verified', true);
  end if;
  if v_row.expires_at < now() or v_row.failed_attempts >= 5 then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_EXPIRED: This code is no longer valid. Ask for a new one.';
  end if;

  if v_row.code_hash <> public.field_agent_otp_hash(v_uid, v_code) then
    update public.field_agent_phone_otps set failed_attempts = failed_attempts + 1 where user_id = v_uid;
    -- Returned, not raised: a raise would roll the attempt counter back.
    return jsonb_build_object('phone', v_row.phone, 'verified', false, 'attempts_left', greatest(0, 4 - v_row.failed_attempts));
  end if;

  update public.field_agent_phone_otps set verified_at = now() where user_id = v_uid;
  return jsonb_build_object('phone', v_row.phone, 'verified', true);
end;
$$;

-- The agent's own record with areas, or null when they have not applied.
create or replace function public.field_agent_own_row(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', a.id,
    'agent_code', a.agent_code, 'full_name', a.full_name, 'phone', a.phone,
    'nid_number', a.nid_number, 'payout_method', a.payout_method, 'payout_number', a.payout_number,
    'status', a.status, 'status_reason', a.status_reason, 'suspended_until', a.suspended_until,
    'balance_frozen', a.balance_frozen, 'trust_score', a.trust_score, 'strikes', a.strikes,
    'submitted_at', a.submitted_at, 'reviewed_at', a.reviewed_at, 'approved_at', a.approved_at,
    'has_referrer', a.referred_by is not null,
    'areas', coalesce((
      select jsonb_agg(jsonb_build_object('district', r.district, 'upazila', r.upazila) order by r.district, r.upazila)
      from public.field_agent_areas r where r.agent_id = a.id), '[]'::jsonb))
  from public.field_agents a
  where a.user_id = p_user_id;
$$;

-- A dated suspension ends by itself, unless three strikes put the agent there.
create or replace function public.field_agent_release_expired_suspensions(p_agent_id uuid default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in
    update public.field_agents
    set status = 'approved', status_reason = null, suspended_until = null
    where status = 'suspended' and suspended_until is not null and suspended_until <= now()
      and (p_agent_id is null or id = p_agent_id)
    returning id
  loop
    perform public.field_agent_log_event(v_id, 'suspension_expired', null, null, 'System');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function public.get_my_field_agent()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_agent_id uuid;
  v_otp public.field_agent_phone_otps%rowtype;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOGIN_REQUIRED: Please log in first.';
  end if;
  select id into v_agent_id from public.field_agents where user_id = v_uid and status = 'suspended';
  if v_agent_id is not null then
    perform public.field_agent_release_expired_suspensions(v_agent_id);
  end if;
  select * into v_otp from public.field_agent_phone_otps where user_id = v_uid;
  return jsonb_build_object(
    'agent', public.field_agent_own_row(v_uid),
    -- A phone proved in the last 24 hours can be used on the application form.
    'verified_phone', case when v_otp.verified_at > now() - interval '24 hours' then v_otp.phone else null end);
end;
$$;

-- First application, or a corrected one while it is pending or rejected.
-- p_areas: [{ "district": "Dhaka", "upazila": "Mirpur" }, ...]; upazila '' = whole district.
create or replace function public.field_agent_apply(
  p_full_name text,
  p_nid_number text,
  p_nid_front_path text,
  p_nid_back_path text,
  p_selfie_path text,
  p_payout_method text,
  p_payout_number text,
  p_areas jsonb,
  p_referral_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := regexp_replace(btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
  v_nid text := regexp_replace(coalesce(p_nid_number, ''), '[\s\-]', '', 'g');
  v_back text := nullif(btrim(coalesce(p_nid_back_path, '')), '');
  v_method text := lower(btrim(coalesce(p_payout_method, '')));
  v_payout text;
  v_code text := upper(nullif(btrim(coalesce(p_referral_code, '')), ''));
  v_otp public.field_agent_phone_otps%rowtype;
  v_existing public.field_agents%rowtype;
  v_referrer uuid;
  v_agent_id uuid;
  v_area_count int;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOGIN_REQUIRED: Please log in first.';
  end if;

  select * into v_existing from public.field_agents where user_id = v_uid for update;
  if found and v_existing.status not in ('pending', 'rejected') then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOCKED: This application has already been reviewed.';
  end if;

  select * into v_otp from public.field_agent_phone_otps where user_id = v_uid;
  if not found or v_otp.verified_at is null or v_otp.verified_at < now() - interval '24 hours' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PHONE_UNVERIFIED: Verify your phone number first.';
  end if;

  if char_length(v_name) < 3 or char_length(v_name) > 80 then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_NAME_INVALID: Enter your full name as on your NID (3 to 80 characters).';
  end if;
  if v_nid !~ '^([0-9]{10}|[0-9]{13}|[0-9]{17})$' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_NID_INVALID: An NID number has 10, 13 or 17 digits.';
  end if;
  if v_method not in ('bkash', 'nagad') then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PAYOUT_INVALID: Choose bKash or Nagad.';
  end if;
  v_payout := public.field_agent_try_phone(p_payout_number);

  -- Images must sit in the caller's own folder of the id-documents bucket.
  if split_part(coalesce(p_nid_front_path, ''), '/', 1) <> v_uid::text
     or split_part(coalesce(p_selfie_path, ''), '/', 1) <> v_uid::text
     or (v_back is not null and split_part(v_back, '/', 1) <> v_uid::text) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_IMAGES_INVALID: Upload your NID photo and selfie again.';
  end if;

  if p_areas is null or jsonb_typeof(p_areas) <> 'array' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_AREAS_INVALID: Choose at least one working area.';
  end if;
  select count(*) into v_area_count
  from (
    select distinct btrim(e ->> 'district') as district, btrim(coalesce(e ->> 'upazila', '')) as upazila
    from jsonb_array_elements(p_areas) e
    where char_length(btrim(coalesce(e ->> 'district', ''))) between 2 and 60
      and char_length(btrim(coalesce(e ->> 'upazila', ''))) <= 60
  ) areas;
  if v_area_count < 1 or v_area_count > 10 or v_area_count <> jsonb_array_length(p_areas) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_AREAS_INVALID: Choose 1 to 10 different working areas.';
  end if;

  -- Friendly messages instead of raw unique-violation errors.
  if exists (select 1 from public.field_agents a where a.phone = v_otp.phone and a.user_id <> v_uid) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PHONE_TAKEN: This phone number is already used by another agent.';
  end if;
  if exists (select 1 from public.field_agents a where a.nid_number = v_nid and a.user_id <> v_uid) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_NID_TAKEN: This NID is already registered to another agent.';
  end if;
  if exists (select 1 from public.field_agents a where a.payout_number = v_payout and a.user_id <> v_uid) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PAYOUT_TAKEN: This payout number is already used by another agent.';
  end if;

  if v_existing.id is null and v_code is not null then
    select id into v_referrer from public.field_agents where agent_code = v_code and status <> 'banned';
    if v_referrer is null then
      raise exception using errcode = 'P0001', message = 'FIELD_AGENT_REFERRAL_UNKNOWN: This referral code was not found.';
    end if;
  end if;

  if v_existing.id is null then
    insert into public.field_agents (user_id, agent_code, full_name, phone, phone_verified_at, nid_number, nid_front_path,
                                     nid_back_path, selfie_path, payout_method, payout_number, referred_by)
    values (v_uid, public.field_agent_new_code(), v_name, v_otp.phone, v_otp.verified_at, v_nid, p_nid_front_path,
            v_back, p_selfie_path, v_method, v_payout, v_referrer)
    returning id into v_agent_id;
    perform public.field_agent_log_event(v_agent_id, 'applied', null, v_uid, 'Agent');
  else
    v_agent_id := v_existing.id;
    update public.field_agents
    set full_name = v_name, phone = v_otp.phone, phone_verified_at = v_otp.verified_at, nid_number = v_nid,
        nid_front_path = p_nid_front_path, nid_back_path = v_back, selfie_path = p_selfie_path,
        payout_method = v_method, payout_number = v_payout,
        status = 'pending', status_reason = null, submitted_at = now(), reviewed_at = null, reviewed_by = null
    where id = v_agent_id;
    delete from public.field_agent_areas where agent_id = v_agent_id;
    perform public.field_agent_log_event(v_agent_id, 'reapplied', null, v_uid, 'Agent');
  end if;

  insert into public.field_agent_areas (agent_id, district, upazila)
  select distinct v_agent_id, btrim(e ->> 'district'), btrim(coalesce(e ->> 'upazila', ''))
  from jsonb_array_elements(p_areas) e;

  return public.field_agent_own_row(v_uid);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Admin list
-- ---------------------------------------------------------------------------
drop view if exists public.field_agents_admin;
create view public.field_agents_admin with (security_invoker = true) as
select
  a.*,
  u.email as user_email,
  u.name as user_name,
  r.full_name as referrer_name,
  r.agent_code as referrer_code,
  coalesce(ar.areas, '[]'::jsonb) as areas,
  -- Plain text copy of the areas so the list search can match a place name.
  coalesce(ar.area_text, '') as area_text,
  coalesce(rc.referred_count, 0)::int as referred_count
from public.field_agents a
left join public.users u on u.id = a.user_id
left join public.field_agents r on r.id = a.referred_by
left join lateral (
  select
    jsonb_agg(jsonb_build_object('district', x.district, 'upazila', x.upazila) order by x.district, x.upazila) as areas,
    string_agg(x.district || ' ' || x.upazila, ' ' order by x.district, x.upazila) as area_text
  from public.field_agent_areas x
  where x.agent_id = a.id
) ar on true
left join lateral (
  select count(*) as referred_count from public.field_agents c where c.referred_by = a.id
) rc on true;

revoke all on public.field_agents_admin from public, anon, authenticated;
grant select on public.field_agents_admin to authenticated, service_role;

create or replace function public.field_agent_admin_row(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(v) from public.field_agents_admin v where v.id = p_agent_id;
$$;

-- ---------------------------------------------------------------------------
-- 8. Admin functions (agents.manage; counts need agents.view)
-- ---------------------------------------------------------------------------
create or replace function public.admin_review_field_agent(p_agent_id uuid, p_approve boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_agent public.field_agents%rowtype;
  v_status text;
  v_audit_id bigint;
begin
  if p_approve is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Choose approve or reject.';
  end if;
  select * into v_agent from public.field_agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Agent was not found.';
  end if;
  if v_agent.status not in ('pending', 'rejected') or (v_agent.status = 'rejected' and not p_approve) then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_INVALID_TRANSITION: Only a pending application can be reviewed (current: %s).', v_agent.status),
      hint = format('entity=field_agent;from=%s;to=%s', v_agent.status, case when p_approve then 'approved' else 'rejected' end);
  end if;
  if not p_approve and v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required to reject. The agent sees it.';
  end if;

  v_status := case when p_approve then 'approved' else 'rejected' end;
  update public.field_agents
  set status = v_status,
      status_reason = case when p_approve then null else v_reason end,
      reviewed_at = now(), reviewed_by = v_actor,
      approved_at = case when p_approve then coalesce(approved_at, now()) else approved_at end
  where id = p_agent_id;

  perform public.field_agent_log_event(p_agent_id, v_status, v_reason, v_actor, public.co_admin_label(v_actor));

  -- Tell the agent. A failed text must never undo the review.
  begin
    insert into public.sms_outbox (event_key, phone, template, payload)
    values (format('agent-review:%s:%s', p_agent_id, floor(extract(epoch from clock_timestamp()))::bigint), v_agent.phone,
            case p_approve when true then 'agent_approved' when false then 'agent_rejected' end, '{}'::jsonb)
    on conflict (event_key) do nothing;
  exception when others then
    raise warning 'field agent review sms not queued: %', sqlerrm;
  end;

  v_audit_id := public.log_admin_action(
    case when p_approve then 'field_agent.approve' else 'field_agent.reject' end, 'field_agent', p_agent_id::text, v_reason,
    jsonb_build_object('status', v_agent.status), jsonb_build_object('status', v_status));
  return jsonb_build_object('row', public.field_agent_admin_row(p_agent_id), 'audit_id', v_audit_id);
end;
$$;

-- p_action: 'suspend' (p_days null = until reinstated), 'reinstate' or 'ban'.
-- A ban also freezes the balance. Reinstating clears strikes only when asked.
create or replace function public.admin_set_field_agent_status(
  p_agent_id uuid, p_action text, p_reason text, p_days int default null, p_clear_strikes boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_agent public.field_agents%rowtype;
  v_to text;
  v_kind text;
  v_audit_id bigint;
begin
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required.';
  end if;
  if p_action not in ('suspend', 'reinstate', 'ban') then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Unknown action.';
  end if;
  if p_action = 'suspend' and p_days is not null and (p_days < 1 or p_days > 365) then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Suspend for 1 to 365 days, or leave the days empty.';
  end if;

  select * into v_agent from public.field_agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Agent was not found.';
  end if;

  v_to := case p_action when 'suspend' then 'suspended' when 'ban' then 'banned' else 'approved' end;
  v_kind := case p_action when 'suspend' then 'suspended' when 'ban' then 'banned' else 'reinstated' end;

  if (p_action = 'suspend' and v_agent.status <> 'approved')
     or (p_action = 'reinstate' and v_agent.status not in ('suspended', 'banned'))
     or (p_action = 'ban' and v_agent.status not in ('approved', 'suspended')) then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_INVALID_TRANSITION: An agent who is %s cannot be moved to %s.', v_agent.status, v_to),
      hint = format('entity=field_agent;from=%s;to=%s', v_agent.status, v_to);
  end if;

  update public.field_agents
  set status = v_to,
      status_reason = case when p_action = 'reinstate' then null else v_reason end,
      suspended_until = case when p_action = 'suspend' and p_days is not null then now() + make_interval(days => p_days) else null end,
      balance_frozen = case when p_action = 'ban' then true else balance_frozen end,
      freeze_reason = case when p_action = 'ban' and not balance_frozen then 'Banned: ' || v_reason else freeze_reason end,
      strikes = case when p_action = 'reinstate' and coalesce(p_clear_strikes, false) then 0 else strikes end
  where id = p_agent_id;

  perform public.field_agent_log_event(p_agent_id, v_kind, v_reason, v_actor, public.co_admin_label(v_actor),
    jsonb_build_object('days', p_days, 'cleared_strikes', p_action = 'reinstate' and coalesce(p_clear_strikes, false)));

  v_audit_id := public.log_admin_action('field_agent.' || p_action, 'field_agent', p_agent_id::text, v_reason,
    jsonb_build_object('status', v_agent.status, 'strikes', v_agent.strikes),
    jsonb_build_object('status', v_to, 'days', p_days));
  return jsonb_build_object('row', public.field_agent_admin_row(p_agent_id), 'audit_id', v_audit_id);
end;
$$;

create or replace function public.admin_set_field_agent_freeze(p_agent_id uuid, p_frozen boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_agent public.field_agents%rowtype;
  v_audit_id bigint;
begin
  if p_frozen is null or v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required.';
  end if;
  select * into v_agent from public.field_agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Agent was not found.';
  end if;
  if v_agent.balance_frozen = p_frozen then
    raise exception using errcode = 'P0001',
      message = case when p_frozen then 'ADMIN_CONFLICT: This balance is already frozen.' else 'ADMIN_CONFLICT: This balance is not frozen.' end;
  end if;
  if not p_frozen and v_agent.status = 'banned' then
    raise exception using errcode = 'P0001', message = 'ADMIN_CONFLICT: A banned agent''s balance stays frozen. Reinstate the agent first.';
  end if;

  update public.field_agents
  set balance_frozen = p_frozen, freeze_reason = case when p_frozen then v_reason else null end
  where id = p_agent_id;

  perform public.field_agent_log_event(p_agent_id, case when p_frozen then 'frozen' else 'unfrozen' end, v_reason, v_actor,
    public.co_admin_label(v_actor));
  v_audit_id := public.log_admin_action(case when p_frozen then 'field_agent.freeze' else 'field_agent.unfreeze' end,
    'field_agent', p_agent_id::text, v_reason,
    jsonb_build_object('balance_frozen', v_agent.balance_frozen), jsonb_build_object('balance_frozen', p_frozen));
  return jsonb_build_object('row', public.field_agent_admin_row(p_agent_id), 'audit_id', v_audit_id);
end;
$$;

-- The third strike suspends an approved agent until an admin reinstates, and
-- freezes the balance.
create or replace function public.admin_add_field_agent_strike(p_agent_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_agent public.field_agents%rowtype;
  v_strikes int;
  v_suspend boolean;
  v_label text;
  v_audit_id bigint;
begin
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required for a strike.';
  end if;
  select * into v_agent from public.field_agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Agent was not found.';
  end if;
  if v_agent.status not in ('approved', 'suspended') then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_CONFLICT: A strike can only be given to an approved or suspended agent (current: %s).', v_agent.status);
  end if;

  v_strikes := v_agent.strikes + 1;
  v_suspend := v_strikes >= 3 and v_agent.status = 'approved';
  v_label := public.co_admin_label(v_actor);

  update public.field_agents
  set strikes = v_strikes,
      status = case when v_suspend then 'suspended' else status end,
      status_reason = case when v_suspend then 'Three strikes. Last: ' || v_reason else status_reason end,
      -- Three strikes always means "until reinstated", even over a dated suspension.
      suspended_until = case when v_strikes >= 3 then null else suspended_until end,
      balance_frozen = case when v_strikes >= 3 then true else balance_frozen end,
      freeze_reason = case when v_strikes >= 3 and not balance_frozen then 'Three strikes' else freeze_reason end
  where id = p_agent_id;

  perform public.field_agent_log_event(p_agent_id, 'strike', v_reason, v_actor, v_label, jsonb_build_object('strikes', v_strikes));
  if v_suspend then
    perform public.field_agent_log_event(p_agent_id, 'suspended', 'Three strikes', v_actor, v_label);
  end if;
  if v_strikes >= 3 and not v_agent.balance_frozen then
    perform public.field_agent_log_event(p_agent_id, 'frozen', 'Three strikes', v_actor, v_label);
  end if;

  v_audit_id := public.log_admin_action('field_agent.strike', 'field_agent', p_agent_id::text, v_reason,
    jsonb_build_object('strikes', v_agent.strikes, 'status', v_agent.status),
    jsonb_build_object('strikes', v_strikes, 'status', case when v_suspend then 'suspended' else v_agent.status end));
  return jsonb_build_object('row', public.field_agent_admin_row(p_agent_id), 'audit_id', v_audit_id);
end;
$$;

-- Also ends dated suspensions that have run out, so the list never shows a stale one.
create or replace function public.admin_field_agent_counts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.assert_admin_permission('agents.view');
  perform public.field_agent_release_expired_suspensions();
  return (
    select jsonb_build_object(
      'pending', count(*) filter (where status = 'pending'),
      'approved', count(*) filter (where status = 'approved'),
      'rejected', count(*) filter (where status = 'rejected'),
      'suspended', count(*) filter (where status = 'suspended'),
      'banned', count(*) filter (where status = 'banned'),
      'frozen', count(*) filter (where balance_frozen))
    from public.field_agents);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Admin functions check their own permission; helpers are server-only.
-- ---------------------------------------------------------------------------
revoke all on function public.field_agent_new_code() from public, anon, authenticated;
revoke all on function public.field_agent_otp_hash(uuid, text) from public, anon, authenticated;
revoke all on function public.field_agent_try_phone(text) from public, anon, authenticated;
revoke all on function public.field_agent_log_event(uuid, text, text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.field_agent_own_row(uuid) from public, anon, authenticated;
revoke all on function public.field_agent_release_expired_suspensions(uuid) from public, anon, authenticated;
revoke all on function public.field_agent_admin_row(uuid) from public, anon, authenticated;
grant execute on function public.field_agent_new_code() to service_role;
grant execute on function public.field_agent_otp_hash(uuid, text) to service_role;
grant execute on function public.field_agent_try_phone(text) to service_role;
grant execute on function public.field_agent_log_event(uuid, text, text, uuid, text, jsonb) to service_role;
grant execute on function public.field_agent_own_row(uuid) to service_role;
grant execute on function public.field_agent_release_expired_suspensions(uuid) to service_role;
grant execute on function public.field_agent_admin_row(uuid) to service_role;

revoke all on function public.field_agent_request_phone_otp(text) from public, anon;
revoke all on function public.field_agent_verify_phone_otp(text) from public, anon;
revoke all on function public.get_my_field_agent() from public, anon;
revoke all on function public.field_agent_apply(text, text, text, text, text, text, text, jsonb, text) from public, anon;
grant execute on function public.field_agent_request_phone_otp(text) to authenticated, service_role;
grant execute on function public.field_agent_verify_phone_otp(text) to authenticated, service_role;
grant execute on function public.get_my_field_agent() to authenticated, service_role;
grant execute on function public.field_agent_apply(text, text, text, text, text, text, text, jsonb, text) to authenticated, service_role;

revoke all on function public.admin_review_field_agent(uuid, boolean, text) from public, anon;
revoke all on function public.admin_set_field_agent_status(uuid, text, text, int, boolean) from public, anon;
revoke all on function public.admin_set_field_agent_freeze(uuid, boolean, text) from public, anon;
revoke all on function public.admin_add_field_agent_strike(uuid, text) from public, anon;
revoke all on function public.admin_field_agent_counts() from public, anon;
grant execute on function public.admin_review_field_agent(uuid, boolean, text) to authenticated, service_role;
grant execute on function public.admin_set_field_agent_status(uuid, text, text, int, boolean) to authenticated, service_role;
grant execute on function public.admin_set_field_agent_freeze(uuid, boolean, text) to authenticated, service_role;
grant execute on function public.admin_add_field_agent_strike(uuid, text) to authenticated, service_role;
grant execute on function public.admin_field_agent_counts() to authenticated, service_role;

commit;
