-- Field agents, phase 2 of prd-field-agents.md: agent listings, the earnings ledger
-- and the listing-unlock commission.
--
--   1. field_agent_settings          one row: commission per unlock (taka) and hold hours
--   2. properties.field_agent_id     which agent submitted a listing
--   3. properties trigger            an approved agent's own new listing is stamped with
--                                    their agent id and always starts 'pending' (admin
--                                    review; auto-approve never applies to agents)
--   4. field_agent_ledger            one row per earning
--   5. contact_views trigger         a paid contact unlock of an agent listing -> one earning
--   6. refund trigger                an approved unlock refund takes that earning back
--   7. agent functions               my listings, my wallet
--   8. field_agent_listings_admin    the review queue the admin section reads
--   9. admin functions               mark a listing fake, read an agent's wallet,
--                                    read / change the settings
--
-- How an earning moves (PRD section 5): it is Pending until available_at (created_at +
-- hold hours), then Payable, then Paid once a payout sets paid_at (phase 4). Taking an
-- earning back: an unpaid one is voided; a paid one gets a negative 'clawback' row that
-- is recovered from later earnings.
--
-- A contact unlock is paid in credits (credit_settings, 19 credits on 2026-12-06), not
-- taka, so the agent's share is a fixed taka amount per unlock, set in the settings row.
--
-- Requires 20261210090000_field_agents.sql, 20260411193000_unlock_refund_parity.sql
-- (contact_views, contact_unlock_refund_requests) and 20261025090000 (admin RPCs).
-- Idempotent. Rollback: scripts/deploy/supabase-selfhost/rollback-field-agent-listings.sql
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261211090000_field_agent_listings.sql
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.

begin;

-- ---------------------------------------------------------------------------
-- 1. Settings (single row)
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_settings (
  id boolean primary key default true check (id),
  -- Taka the agent earns each time a customer pays to unlock one of their listings.
  unlock_commission_bdt numeric(10,2) not null default 10 check (unlock_commission_bdt between 0 and 1000),
  -- Hours an earning stays Pending before it becomes Payable.
  hold_hours int not null default 12 check (hold_hours between 0 and 720),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

insert into public.field_agent_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Listing ownership
-- ---------------------------------------------------------------------------
alter table public.properties
  add column if not exists field_agent_id uuid references public.field_agents(id) on delete set null;

create index if not exists idx_properties_field_agent
  on public.properties (field_agent_id, created_at desc) where field_agent_id is not null;

-- ---------------------------------------------------------------------------
-- 3. Stamp and guard. Not SECURITY DEFINER on purpose: current_user must stay the
--    caller's role. The lookup goes through a definer helper because agents cannot
--    read field_agents directly.
-- ---------------------------------------------------------------------------
-- The caller's own agent id when they are an approved agent, else null. Takes no
-- argument so it cannot be used to look anyone else up.
create or replace function public.field_agent_active_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.field_agents where user_id = auth.uid() and status = 'approved';
$$;

create or replace function public.properties_stamp_field_agent()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_agent_id uuid;
begin
  -- Service role and SQL console writes are trusted as given.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- A browser can never attach a listing to an agent or detach it.
    new.field_agent_id := old.field_agent_id;
    return new;
  end if;

  new.field_agent_id := null;
  if auth.uid() is not null and new.user_id = auth.uid() then
    v_agent_id := public.field_agent_active_id();
    if v_agent_id is not null then
      new.field_agent_id := v_agent_id;
      -- Agent listings are always reviewed by an admin (PRD decision 7).
      new.status := 'pending';
      new.reviewed_at := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_properties_stamp_field_agent on public.properties;
create trigger trg_properties_stamp_field_agent
  before insert or update on public.properties
  for each row execute function public.properties_stamp_field_agent();

-- ---------------------------------------------------------------------------
-- 4. Ledger. Kinds for later phases are already allowed so those phases only insert.
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_ledger (
  id bigint generated always as identity primary key,
  agent_id uuid not null references public.field_agents(id) on delete cascade,
  kind text not null check (kind in (
    'unlock', 'house_finding', 'ad', 'referral_bonus', 'referral_l1', 'referral_l2', 'clawback', 'opening', 'adjustment')),
  -- Negative only for clawback and adjustment rows.
  amount_bdt numeric(12,2) not null check (amount_bdt <> 0),
  -- Pending before this moment, Payable after.
  available_at timestamptz not null,
  property_id uuid references public.properties(id) on delete set null,
  -- One earning per unlock, ever: a re-fired trigger cannot pay twice.
  contact_view_id uuid unique,
  -- For a clawback row: the paid earning it takes back.
  reverses_id bigint unique references public.field_agent_ledger(id) on delete set null,
  note text,
  voided_at timestamptz,
  void_reason text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  check (amount_bdt > 0 or kind in ('clawback', 'adjustment')),
  check (voided_at is null or paid_at is null)
);

create index if not exists idx_field_agent_ledger_agent on public.field_agent_ledger (agent_id, created_at desc);
create index if not exists idx_field_agent_ledger_property on public.field_agent_ledger (property_id) where property_id is not null;

alter table public.field_agent_settings enable row level security;
alter table public.field_agent_ledger enable row level security;
revoke all on public.field_agent_settings, public.field_agent_ledger from public, anon, authenticated;
grant all on public.field_agent_settings, public.field_agent_ledger to service_role;
grant select on public.field_agent_settings, public.field_agent_ledger to authenticated;

drop policy if exists field_agent_settings_admin_read on public.field_agent_settings;
create policy field_agent_settings_admin_read on public.field_agent_settings
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

drop policy if exists field_agent_ledger_admin_read on public.field_agent_ledger;
create policy field_agent_ledger_admin_read on public.field_agent_ledger
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

-- { pending, payable, paid } in taka for one agent. Payable can be negative after a clawback.
create or replace function public.field_agent_balances(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'pending', coalesce(sum(amount_bdt) filter (where paid_at is null and available_at > now()), 0),
    'payable', coalesce(sum(amount_bdt) filter (where paid_at is null and available_at <= now()), 0),
    'paid', coalesce(sum(amount_bdt) filter (where paid_at is not null), 0))
  from public.field_agent_ledger
  where agent_id = p_agent_id and voided_at is null;
$$;

-- Takes one earning back. Unpaid: voided. Paid: a negative clawback row, payable at once.
create or replace function public.field_agent_reverse_entry(p_entry_id bigint, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry public.field_agent_ledger%rowtype;
begin
  select * into v_entry from public.field_agent_ledger where id = p_entry_id for update;
  if not found or v_entry.voided_at is not null or v_entry.amount_bdt <= 0 then
    return;
  end if;
  if v_entry.paid_at is null then
    update public.field_agent_ledger set voided_at = now(), void_reason = p_reason where id = p_entry_id;
  else
    insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, property_id, reverses_id, note)
    values (v_entry.agent_id, 'clawback', -v_entry.amount_bdt, now(), v_entry.property_id, v_entry.id, p_reason)
    on conflict (reverses_id) do nothing;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Unlock commission. Earned when: the unlock cost credits, the listing is an
--    approved agent listing, the agent is approved, and the customer is not the agent.
--    Any failure is logged and swallowed: a commission problem must never stop a
--    customer from unlocking a contact.
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_credit_unlock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents%rowtype;
  v_settings public.field_agent_settings%rowtype;
begin
  begin
    if coalesce(new.credits_spent, 0) <= 0 then
      return new;
    end if;
    select a.* into v_agent
    from public.properties p
    join public.field_agents a on a.id = p.field_agent_id
    where p.id = new.property_id and p.status = 'approved';
    if not found or v_agent.status <> 'approved' or v_agent.user_id = new.user_id then
      return new;
    end if;
    select * into v_settings from public.field_agent_settings where id;
    if not found or v_settings.unlock_commission_bdt <= 0 then
      return new;
    end if;
    insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, property_id, contact_view_id)
    values (v_agent.id, 'unlock', v_settings.unlock_commission_bdt,
            now() + make_interval(hours => v_settings.hold_hours), new.property_id, new.id)
    on conflict (contact_view_id) do nothing;
  exception when others then
    raise warning 'field agent unlock commission not recorded for contact view %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_contact_views_field_agent_commission on public.contact_views;
create trigger trg_contact_views_field_agent_commission
  after insert on public.contact_views
  for each row execute function public.field_agent_credit_unlock();

-- ---------------------------------------------------------------------------
-- 6. Refund -> the earning is taken back. Same rule: never block the refund.
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_reverse_refunded_unlock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry_id bigint;
begin
  begin
    select id into v_entry_id from public.field_agent_ledger where contact_view_id = new.contact_view_id;
    if v_entry_id is not null then
      perform public.field_agent_reverse_entry(v_entry_id, 'Customer refund: ' || coalesce(new.reason_code, 'approved'));
    end if;
  exception when others then
    raise warning 'field agent commission not reversed for refund %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_unlock_refund_field_agent_reverse on public.contact_unlock_refund_requests;
create trigger trg_unlock_refund_field_agent_reverse
  after update of status on public.contact_unlock_refund_requests
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.field_agent_reverse_refunded_unlock();

-- ---------------------------------------------------------------------------
-- 7. Agent functions (the agent's own data only)
-- ---------------------------------------------------------------------------
-- The caller's agent id, or an error when they are not an agent at all.
create or replace function public.field_agent_require_self()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LOGIN_REQUIRED: Please log in first.';
  end if;
  select id into v_id from public.field_agents where user_id = auth.uid();
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_NOT_AGENT: You have not applied as an agent yet.';
  end if;
  return v_id;
end;
$$;

-- Newest 100 listings the agent submitted, with what each one earned.
create or replace function public.field_agent_my_listings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_agent_id uuid := public.field_agent_require_self();
begin
  return coalesce((
    select jsonb_agg(to_jsonb(l) order by l.created_at desc)
    from (
      select
        p.id,
        p.property_id_number,
        p.category,
        p.property_type,
        p.area,
        p.state_district,
        p.rent_amount_bdt,
        p.is_rent_negotiable,
        p.status,
        case when p.status = 'rejected' then p.moderation_reason else null end as reject_reason,
        coalesce(p.is_active, true) as is_active,
        p.created_at,
        (select count(*) from public.property_images i where i.property_id = p.id)::int as photo_count,
        coalesce(e.unlocks, 0)::int as unlocks,
        coalesce(e.earned_bdt, 0) as earned_bdt
      from public.properties p
      left join lateral (
        select count(*) as unlocks, sum(g.amount_bdt) as earned_bdt
        from public.field_agent_ledger g
        where g.property_id = p.id and g.agent_id = v_agent_id and g.kind = 'unlock' and g.voided_at is null
      ) e on true
      where p.field_agent_id = v_agent_id and p.deleted_at is null
      order by p.created_at desc
      limit 100
    ) l), '[]'::jsonb);
end;
$$;

-- Balances, the two settings the agent should know, and the newest 50 entries.
create or replace function public.field_agent_my_wallet()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_agent_id uuid := public.field_agent_require_self();
  v_settings public.field_agent_settings%rowtype;
begin
  select * into v_settings from public.field_agent_settings where id;
  return jsonb_build_object(
    'balances', public.field_agent_balances(v_agent_id),
    'unlock_commission_bdt', coalesce(v_settings.unlock_commission_bdt, 0),
    'hold_hours', coalesce(v_settings.hold_hours, 0),
    'entries', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc)
      from (
        select g.id, g.kind, g.amount_bdt, g.available_at, g.created_at, g.paid_at, g.voided_at,
               -- Added by the payouts migration; read through jsonb so this works before it too.
               to_jsonb(g) ->> 'payout_id' as payout_id,
               p.property_id_number, p.area
        from public.field_agent_ledger g
        left join public.properties p on p.id = g.property_id
        where g.agent_id = v_agent_id
        order by g.created_at desc, g.id desc
        limit 50
      ) x), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Review queue. duplicate_phone_count: other live listings with the same owner
--    number, so the reviewer can spot a duplicate (a duplicate earns nothing: reject it).
-- ---------------------------------------------------------------------------
drop view if exists public.field_agent_listings_admin;
create view public.field_agent_listings_admin with (security_invoker = true) as
select
  p.id,
  p.property_id_number,
  p.category,
  p.property_type,
  p.area,
  p.sub_area,
  p.state_district,
  p.rent_amount_bdt,
  p.is_rent_negotiable,
  p.contact_number,
  p.lat is not null and p.lng is not null as has_map_pin,
  p.status,
  p.moderation_reason,
  coalesce(p.is_active, true) as is_active,
  p.created_at,
  p.reviewed_at,
  p.field_agent_id,
  a.full_name as agent_name,
  a.agent_code,
  a.phone as agent_phone,
  a.status as agent_status,
  a.strikes as agent_strikes,
  (select count(*) from public.property_images i where i.property_id = p.id)::int as photo_count,
  (select count(*) from public.properties d
    where d.contact_number = p.contact_number and d.id <> p.id and d.status = 'approved'
      and coalesce(d.is_active, true) and d.deleted_at is null)::int as duplicate_phone_count,
  coalesce(e.unlocks, 0)::int as unlocks,
  coalesce(e.earned_bdt, 0) as earned_bdt
from public.properties p
join public.field_agents a on a.id = p.field_agent_id
left join lateral (
  select count(*) as unlocks, sum(g.amount_bdt) as earned_bdt
  from public.field_agent_ledger g
  where g.property_id = p.id and g.kind = 'unlock' and g.voided_at is null
) e on true
where p.deleted_at is null;

revoke all on public.field_agent_listings_admin from public, anon, authenticated;
grant select on public.field_agent_listings_admin to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Admin functions
-- ---------------------------------------------------------------------------
-- A fake listing: rejected, the agent gets a strike (the third suspends and freezes),
-- and every earning from it is taken back.
create or replace function public.admin_mark_field_agent_listing_fake(p_property_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_property public.properties%rowtype;
  v_entry_id bigint;
  v_reversed int := 0;
  v_strike jsonb;
  v_audit_id bigint;
begin
  perform public.assert_admin_permission('properties.moderate');
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Say why this listing is fake.';
  end if;
  select * into v_property from public.properties where id = p_property_id for update;
  if not found or v_property.field_agent_id is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Agent listing was not found.';
  end if;

  if v_property.status is distinct from 'rejected' then
    perform public.admin_set_property_status(array[p_property_id], 'rejected', 'Fake listing: ' || v_reason);
  end if;

  for v_entry_id in
    select id from public.field_agent_ledger
    where property_id = p_property_id and agent_id = v_property.field_agent_id and voided_at is null and amount_bdt > 0
  loop
    perform public.field_agent_reverse_entry(v_entry_id, 'Fake listing: ' || v_reason);
    v_reversed := v_reversed + 1;
  end loop;

  -- A strike needs an approved or suspended agent; a banned one is already out.
  if exists (select 1 from public.field_agents where id = v_property.field_agent_id and status in ('approved', 'suspended')) then
    v_strike := public.admin_add_field_agent_strike(
      v_property.field_agent_id, format('Fake listing %s: %s', v_property.property_id_number, v_reason));
  end if;

  v_audit_id := public.log_admin_action('field_agent.listing_fake', 'property', p_property_id::text, v_reason,
    jsonb_build_object('status', v_property.status),
    jsonb_build_object('status', 'rejected', 'earnings_reversed', v_reversed, 'strike_given', v_strike is not null),
    jsonb_build_object('field_agent_id', v_property.field_agent_id));
  return jsonb_build_object(
    'row', (select to_jsonb(v) from public.field_agent_listings_admin v where v.id = p_property_id),
    'audit_id', v_audit_id);
end;
$$;

-- Balances and the newest 50 ledger entries of one agent.
create or replace function public.admin_field_agent_wallet(p_agent_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.assert_admin_permission('agents.view');
  return jsonb_build_object(
    'balances', public.field_agent_balances(p_agent_id),
    'listings', (select count(*) from public.properties p where p.field_agent_id = p_agent_id and p.deleted_at is null),
    'live_listings', (select count(*) from public.properties p
                      where p.field_agent_id = p_agent_id and p.deleted_at is null and p.status = 'approved' and coalesce(p.is_active, true)),
    'entries', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc)
      from (
        select g.id, g.kind, g.amount_bdt, g.available_at, g.created_at, g.paid_at, g.voided_at, g.void_reason, g.note,
               to_jsonb(g) ->> 'payout_id' as payout_id,
               p.property_id_number
        from public.field_agent_ledger g
        left join public.properties p on p.id = g.property_id
        where g.agent_id = p_agent_id
        order by g.created_at desc, g.id desc
        limit 50
      ) x), '[]'::jsonb));
end;
$$;

create or replace function public.admin_get_field_agent_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.assert_admin_permission('agents.view');
  return (
    select jsonb_build_object(
      'unlock_commission_bdt', s.unlock_commission_bdt,
      'hold_hours', s.hold_hours,
      'updated_at', s.updated_at,
      -- What a customer pays for one unlock today, for reference next to the commission.
      'unlock_cost_credits', (select greatest(coalesce(c.property_listing, c.contact_view, c.photo_view, 20), 0)
                              from public.credit_settings c where c.id = true))
    from public.field_agent_settings s where s.id);
end;
$$;

-- Money rules: settings.manage. A change applies to earnings made after it.
create or replace function public.admin_update_field_agent_settings(p_unlock_commission_bdt numeric, p_hold_hours int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('settings.manage');
  v_before public.field_agent_settings%rowtype;
  v_audit_id bigint;
begin
  if p_unlock_commission_bdt is null or p_unlock_commission_bdt < 0 or p_unlock_commission_bdt > 1000 then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Commission per unlock must be between 0 and 1,000 BDT.';
  end if;
  if p_hold_hours is null or p_hold_hours < 0 or p_hold_hours > 720 then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Hold must be between 0 and 720 hours.';
  end if;
  select * into v_before from public.field_agent_settings where id for update;
  update public.field_agent_settings
  set unlock_commission_bdt = round(p_unlock_commission_bdt, 2), hold_hours = p_hold_hours, updated_at = now(), updated_by = v_actor
  where id;
  v_audit_id := public.log_admin_action('field_agent.settings', 'field_agent_settings', 'settings', null,
    jsonb_build_object('unlock_commission_bdt', v_before.unlock_commission_bdt, 'hold_hours', v_before.hold_hours),
    jsonb_build_object('unlock_commission_bdt', round(p_unlock_commission_bdt, 2), 'hold_hours', p_hold_hours));
  return jsonb_build_object('row', public.admin_get_field_agent_settings(), 'audit_id', v_audit_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Admin functions check their own permission; helpers are server-only.
-- ---------------------------------------------------------------------------
revoke all on function public.field_agent_active_id() from public, anon;
grant execute on function public.field_agent_active_id() to authenticated, service_role;
revoke all on function public.properties_stamp_field_agent() from public, anon;
grant execute on function public.properties_stamp_field_agent() to authenticated, service_role;

revoke all on function public.field_agent_balances(uuid) from public, anon, authenticated;
revoke all on function public.field_agent_reverse_entry(bigint, text) from public, anon, authenticated;
revoke all on function public.field_agent_credit_unlock() from public, anon, authenticated;
revoke all on function public.field_agent_reverse_refunded_unlock() from public, anon, authenticated;
revoke all on function public.field_agent_require_self() from public, anon, authenticated;
grant execute on function public.field_agent_balances(uuid) to service_role;
grant execute on function public.field_agent_reverse_entry(bigint, text) to service_role;
grant execute on function public.field_agent_credit_unlock() to service_role;
grant execute on function public.field_agent_reverse_refunded_unlock() to service_role;
grant execute on function public.field_agent_require_self() to service_role;

revoke all on function public.field_agent_my_listings() from public, anon;
revoke all on function public.field_agent_my_wallet() from public, anon;
grant execute on function public.field_agent_my_listings() to authenticated, service_role;
grant execute on function public.field_agent_my_wallet() to authenticated, service_role;

revoke all on function public.admin_mark_field_agent_listing_fake(uuid, text) from public, anon;
revoke all on function public.admin_field_agent_wallet(uuid) from public, anon;
revoke all on function public.admin_get_field_agent_settings() from public, anon;
revoke all on function public.admin_update_field_agent_settings(numeric, int) from public, anon;
grant execute on function public.admin_mark_field_agent_listing_fake(uuid, text) to authenticated, service_role;
grant execute on function public.admin_field_agent_wallet(uuid) to authenticated, service_role;
grant execute on function public.admin_get_field_agent_settings() to authenticated, service_role;
grant execute on function public.admin_update_field_agent_settings(numeric, int) to authenticated, service_role;

commit;
