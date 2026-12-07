-- Field agents, phase 3 of prd-field-agents.md: leads from paid house-search orders.
--
--   1. field_agent_settings          + house-finding fee, claim timeout, response timeout
--   2. field_agent_leads             one lead per paid customer order
--   3. field_agent_ledger.lead_id    one earning per completed lead
--   4. routing helpers               who can see an open lead, and when
--   5. order triggers                paid order -> lead (when its area matches a place
--                                    agents work in); refunded / cancelled order -> lead
--                                    closed and its earning taken back
--   6. agent functions               pool, my leads, claim, options sent, send code, confirm
--   7. field_agent_leads_admin,
--      field_agent_lead_candidates_admin   what the admin Leads section reads
--   8. admin functions               place an order as a lead, assign, release, cancel,
--                                    complete by hand, counts, settings
--
-- A lead's life: open -> claimed -> options_sent -> completed. It is separate from the
-- customer order's own status machine, which this file never changes.
--
-- Routing (PRD section 7). An open lead is offered to approved agents:
--   * first to those working in its sub-district (or its whole district when the lead has
--     no sub-district), agents with trust 80+ straight away and the rest 5 minutes later;
--   * after the claim timeout, to every agent working anywhere in the district.
-- The first to claim gets it and only then sees the customer's name and phone. A claimed
-- lead with no options sent inside the response timeout goes back to the pool, costs the
-- agent 10 trust points, and that agent cannot claim it again. An admin can assign,
-- release, cancel or complete at any time.
--
-- Completion: the customer is texted a 4-digit code and gives it to the agent once the
-- home is confirmed; the agent enters it and the house-finding fee enters the ledger.
--
-- There is no scheduler: expired claims are swept whenever an agent or admin loads leads.
--
-- Requires 20261211090000_field_agent_listings.sql, 20261116090000_customer_orders.sql
-- and 20261130090000_sms_outbox.sql.
-- Idempotent. Rollback: scripts/deploy/supabase-selfhost/rollback-field-agent-leads.sql
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261212090000_field_agent_leads.sql
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.

begin;

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------
alter table public.field_agent_settings
  add column if not exists house_finding_fee_bdt numeric(10,2) not null default 200
    check (house_finding_fee_bdt between 0 and 10000),
  -- Minutes a new lead is offered only to agents of its own sub-district.
  add column if not exists lead_claim_minutes int not null default 15 check (lead_claim_minutes between 1 and 1440),
  -- Hours an agent has, after claiming, to send the customer options.
  add column if not exists lead_response_hours int not null default 4 check (lead_response_hours between 1 and 168);

-- New history kinds for field_agent_events.
alter table public.field_agent_events drop constraint if exists field_agent_events_kind_check;
alter table public.field_agent_events add constraint field_agent_events_kind_check check (kind in (
  'applied', 'reapplied', 'approved', 'rejected', 'suspended', 'reinstated', 'banned',
  'frozen', 'unfrozen', 'strike', 'suspension_expired', 'lead_expired'));

-- ---------------------------------------------------------------------------
-- 2. Leads
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_leads (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.customer_orders(id) on delete cascade,
  district text not null check (char_length(district) between 2 and 60),
  -- '' = anywhere in the district.
  upazila text not null default '' check (char_length(upazila) <= 60),
  status text not null default 'open' check (status in ('open', 'claimed', 'options_sent', 'completed', 'cancelled')),
  agent_id uuid references public.field_agents(id) on delete set null,
  -- When the lead (re)entered the pool, and when it opens to the whole district.
  opened_at timestamptz not null default now(),
  district_wide_at timestamptz not null,
  claimed_at timestamptz,
  respond_by timestamptz,
  options_note text,
  options_sent_at timestamptz,
  completed_at timestamptz,
  completed_by_label text,
  fee_bdt numeric(10,2),
  cancelled_at timestamptz,
  cancel_reason text,
  -- Agents who let this lead expire or were taken off it; they are not offered it again.
  excluded_agent_ids uuid[] not null default '{}',
  -- Customer confirmation code: only its hash is stored.
  code_hash text,
  code_sent_at timestamptz,
  code_sends int not null default 0,
  code_failed_attempts int not null default 0,
  created_by_label text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status in ('open', 'cancelled') or agent_id is not null or status = 'completed')
);

create index if not exists idx_field_agent_leads_open on public.field_agent_leads (district, upazila) where status = 'open';
create index if not exists idx_field_agent_leads_agent on public.field_agent_leads (agent_id, status) where agent_id is not null;
create index if not exists idx_field_agent_leads_status on public.field_agent_leads (status, created_at desc);

drop trigger if exists trg_field_agent_leads_set_updated_at on public.field_agent_leads;
create trigger trg_field_agent_leads_set_updated_at
  before update on public.field_agent_leads
  for each row execute function public.set_updated_at();

alter table public.field_agent_leads enable row level security;
revoke all on public.field_agent_leads from public, anon, authenticated;
grant all on public.field_agent_leads to service_role;
grant select on public.field_agent_leads to authenticated;

-- Leads carry customer contact details: the same permission as customer orders.
drop policy if exists field_agent_leads_admin_read on public.field_agent_leads;
create policy field_agent_leads_admin_read on public.field_agent_leads
  for select to authenticated
  using ((select public.admin_has_permission('orders.manage')));

-- ---------------------------------------------------------------------------
-- 3. Ledger link
-- ---------------------------------------------------------------------------
alter table public.field_agent_ledger
  add column if not exists lead_id uuid references public.field_agent_leads(id) on delete set null;
create unique index if not exists uq_field_agent_ledger_lead
  on public.field_agent_ledger (lead_id) where lead_id is not null and kind = 'house_finding';

-- ---------------------------------------------------------------------------
-- 4. Routing helpers
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_lead_code_hash(p_lead_id uuid, p_code text)
returns text
language sql
stable
as $$
  select encode(sha256(convert_to(p_lead_id::text || ':' || coalesce(p_code, ''), 'UTF8')), 'hex');
$$;

-- True when this approved agent is currently offered this open lead.
create or replace function public.field_agent_lead_offered(p_lead public.field_agent_leads, p_agent public.field_agents)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_lead.status = 'open'
    and p_agent.status = 'approved'
    and not (p_agent.id = any(p_lead.excluded_agent_ids))
    -- Lower-trust agents see a lead five minutes after it opens.
    and (p_agent.trust_score >= 80 or now() >= p_lead.opened_at + interval '5 minutes')
    and exists (
      select 1 from public.field_agent_areas a
      where a.agent_id = p_agent.id and a.district = p_lead.district
        and (now() >= p_lead.district_wide_at or a.upazila = '' or p_lead.upazila = '' or a.upazila = p_lead.upazila));
$$;

-- What an agent may know about a lead. The customer's name and phone are included
-- only for the agent who holds it.
create or replace function public.field_agent_lead_row(p_lead public.field_agent_leads, p_with_contact boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_lead.id, 'status', p_lead.status, 'district', p_lead.district, 'upazila', p_lead.upazila,
    'opened_at', p_lead.opened_at, 'claimed_at', p_lead.claimed_at, 'respond_by', p_lead.respond_by,
    'options_note', p_lead.options_note, 'options_sent_at', p_lead.options_sent_at,
    'completed_at', p_lead.completed_at, 'fee_bdt', p_lead.fee_bdt,
    'code_sent_at', p_lead.code_sent_at, 'code_sends', p_lead.code_sends,
    'order_no', o.order_no, 'area', o.area, 'rooms', o.rooms, 'budget_min', o.budget_min, 'budget_max', o.budget_max,
    'move_in_date', o.move_in_date, 'tenant_type', o.tenant_type, 'bathrooms', o.bathrooms,
    'requirement_notes', o.requirement_notes,
    'customer_name', case when p_with_contact then o.customer_name else null end,
    'customer_phone', case when p_with_contact then o.customer_phone else null end,
    'customer_has_phone', o.customer_phone is not null)
  from public.customer_orders o
  where o.id = p_lead.order_id;
$$;

-- Texts up to 10 of the agents a newly opened lead is offered to, best trust first.
create or replace function public.field_agent_notify_lead(p_lead_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.field_agent_leads%rowtype;
begin
  select * into v_lead from public.field_agent_leads where id = p_lead_id;
  if not found or v_lead.status <> 'open' then
    return;
  end if;
  insert into public.sms_outbox (event_key, phone, template, payload)
  select format('agent-lead:%s:%s:%s', v_lead.id, floor(extract(epoch from v_lead.opened_at))::bigint, a.id), a.phone, 'agent_new_lead',
         jsonb_build_object('place', case when v_lead.upazila <> '' then v_lead.upazila else v_lead.district end)
  from public.field_agents a
  where a.status = 'approved'
    and not (a.id = any(v_lead.excluded_agent_ids))
    and exists (
      select 1 from public.field_agent_areas r
      where r.agent_id = a.id and r.district = v_lead.district
        and (r.upazila = '' or v_lead.upazila = '' or r.upazila = v_lead.upazila))
  order by a.trust_score desc, a.approved_at
  limit 10
  on conflict (event_key) do nothing;
exception when others then
  raise warning 'field agent lead sms not queued for %: %', p_lead_id, sqlerrm;
end;
$$;

-- Creates the lead of a paid order in a place. Returns its id, or null when the
-- order already has one.
create or replace function public.field_agent_open_lead(p_order_id uuid, p_district text, p_upazila text, p_by text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.field_agent_settings%rowtype;
  v_id uuid;
begin
  select * into v_settings from public.field_agent_settings where id;
  insert into public.field_agent_leads (order_id, district, upazila, district_wide_at, created_by_label)
  values (p_order_id, btrim(p_district), btrim(coalesce(p_upazila, '')),
          now() + make_interval(mins => coalesce(v_settings.lead_claim_minutes, 15)), p_by)
  on conflict (order_id) do nothing
  returning id into v_id;
  if v_id is not null then
    perform public.field_agent_notify_lead(v_id);
  end if;
  return v_id;
end;
$$;

-- Puts a held lead back in the pool. p_exclude: the agent is not offered it again.
create or replace function public.field_agent_reopen_lead(p_lead_id uuid, p_exclude boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.field_agent_leads
  set status = 'open',
      excluded_agent_ids = case when p_exclude and agent_id is not null and not (agent_id = any(excluded_agent_ids))
                                then excluded_agent_ids || agent_id else excluded_agent_ids end,
      agent_id = null, claimed_at = null, respond_by = null, options_note = null, options_sent_at = null,
      code_hash = null, code_sent_at = null, code_failed_attempts = 0,
      opened_at = now(),
      -- A returned lead goes to the whole district at once: the first offer already had its turn.
      district_wide_at = now()
  where id = p_lead_id;
  perform public.field_agent_notify_lead(p_lead_id);
end;
$$;

-- Returns claimed leads whose response time ran out to the pool; each costs the agent
-- 10 trust points. Called whenever leads are loaded.
create or replace function public.field_agent_sweep_leads()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead record;
  v_count int := 0;
begin
  for v_lead in
    select id, agent_id from public.field_agent_leads
    where status = 'claimed' and respond_by is not null and respond_by < now()
    for update skip locked
  loop
    update public.field_agents set trust_score = greatest(0, trust_score - 10) where id = v_lead.agent_id;
    perform public.field_agent_log_event(v_lead.agent_id, 'lead_expired', 'No options sent in time', null, 'System',
      jsonb_build_object('lead_id', v_lead.id, 'trust_change', -10));
    perform public.field_agent_reopen_lead(v_lead.id, true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Pays the house-finding fee for a lead and closes it.
create or replace function public.field_agent_complete_lead(p_lead_id uuid, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.field_agent_leads%rowtype;
  v_settings public.field_agent_settings%rowtype;
begin
  select * into v_lead from public.field_agent_leads where id = p_lead_id for update;
  select * into v_settings from public.field_agent_settings where id;
  update public.field_agent_leads
  set status = 'completed', completed_at = now(), completed_by_label = p_by, fee_bdt = v_settings.house_finding_fee_bdt,
      respond_by = null, code_hash = null
  where id = p_lead_id;
  if v_settings.house_finding_fee_bdt > 0 then
    insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, lead_id)
    values (v_lead.agent_id, 'house_finding', v_settings.house_finding_fee_bdt,
            now() + make_interval(hours => v_settings.hold_hours), p_lead_id)
    on conflict do nothing;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Order triggers. Neither may ever block a payment or an order change.
-- ---------------------------------------------------------------------------
-- A newly paid order with a phone number becomes a lead when its area text names a
-- place approved agents work in (longest sub-district name first, then a district).
-- Anything else waits in the admin "Needs a place" list.
create or replace function public.field_agent_lead_from_paid_order()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place record;
begin
  begin
    if new.payment_verified_at is null or new.deleted_at is not null or new.customer_phone is null
       or nullif(btrim(coalesce(new.area, '')), '') is null
       or new.status in ('COMPLETED', 'CANCELLED', 'REFUNDED', 'REFUND_REQUESTED', 'SELF_SERVICE') then
      return new;
    end if;
    select r.district, r.upazila into v_place
    from public.field_agent_areas r
    join public.field_agents a on a.id = r.agent_id and a.status = 'approved'
    where (r.upazila <> '' and new.area ilike '%' || r.upazila || '%')
       or (r.upazila = '' and new.area ilike '%' || r.district || '%')
    order by (r.upazila <> '') desc, char_length(r.upazila) desc
    limit 1;
    if found then
      perform public.field_agent_open_lead(new.id, v_place.district, v_place.upazila, 'System');
    end if;
  exception when others then
    raise warning 'field agent lead not created for order %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_customer_orders_field_agent_lead on public.customer_orders;
create trigger trg_customer_orders_field_agent_lead
  after update of payment_verified_at on public.customer_orders
  for each row
  when (new.payment_verified_at is not null and old.payment_verified_at is null)
  execute function public.field_agent_lead_from_paid_order();

-- Refunded or cancelled order: an unfinished lead is cancelled; a refunded order also
-- takes the house-finding fee back from the agent.
create or replace function public.field_agent_lead_on_order_closed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.field_agent_leads%rowtype;
  v_entry_id bigint;
begin
  begin
    select * into v_lead from public.field_agent_leads where order_id = new.id for update;
    if not found then
      return new;
    end if;
    if v_lead.status in ('open', 'claimed', 'options_sent') then
      update public.field_agent_leads
      set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Order ' || lower(new.status), respond_by = null, code_hash = null
      where id = v_lead.id;
    elsif v_lead.status = 'completed' and new.status = 'REFUNDED' then
      select id into v_entry_id from public.field_agent_ledger where lead_id = v_lead.id and kind = 'house_finding';
      if v_entry_id is not null then
        perform public.field_agent_reverse_entry(v_entry_id, 'Customer order refunded');
      end if;
    end if;
  exception when others then
    raise warning 'field agent lead not closed for order %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_customer_orders_field_agent_lead_closed on public.customer_orders;
create trigger trg_customer_orders_field_agent_lead_closed
  after update of status on public.customer_orders
  for each row
  when (new.status in ('REFUNDED', 'CANCELLED') and old.status is distinct from new.status)
  execute function public.field_agent_lead_on_order_closed();

-- ---------------------------------------------------------------------------
-- 6. Agent functions
-- ---------------------------------------------------------------------------
-- The caller's own agent row, which must be approved to work leads.
create or replace function public.field_agent_require_active()
returns public.field_agents
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents%rowtype;
begin
  select * into v_agent from public.field_agents where id = public.field_agent_require_self();
  if v_agent.status <> 'approved' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_NOT_ACTIVE: Your agent account is not active.';
  end if;
  return v_agent;
end;
$$;

-- { pool: leads offered to me (no customer contact), mine: leads I hold or finished }
create or replace function public.field_agent_my_leads()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents%rowtype;
  v_settings public.field_agent_settings%rowtype;
begin
  select * into v_agent from public.field_agents where id = public.field_agent_require_self();
  perform public.field_agent_sweep_leads();
  select * into v_settings from public.field_agent_settings where id;
  return jsonb_build_object(
    'fee_bdt', coalesce(v_settings.house_finding_fee_bdt, 0),
    'response_hours', coalesce(v_settings.lead_response_hours, 4),
    'pool', coalesce((
      select jsonb_agg(public.field_agent_lead_row(l, false) order by l.opened_at)
      from public.field_agent_leads l
      where l.status = 'open' and public.field_agent_lead_offered(l, v_agent)), '[]'::jsonb),
    'mine', coalesce((
      select jsonb_agg(public.field_agent_lead_row(m, m.status in ('claimed', 'options_sent'))
                       order by (m.status <> 'completed') desc, m.updated_at desc)
      from public.field_agent_leads m
      where m.id in (
        select x.id from public.field_agent_leads x
        where x.agent_id = v_agent.id and x.status in ('claimed', 'options_sent', 'completed')
        order by (x.status <> 'completed') desc, x.updated_at desc
        limit 30)), '[]'::jsonb));
end;
$$;

-- First come, first served. An agent may hold at most 3 unfinished leads.
create or replace function public.field_agent_claim_lead(p_lead_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_lead public.field_agent_leads%rowtype;
  v_settings public.field_agent_settings%rowtype;
begin
  perform public.field_agent_sweep_leads();
  if (select count(*) from public.field_agent_leads where agent_id = v_agent.id and status in ('claimed', 'options_sent')) >= 3 then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_LIMIT: Finish one of your current jobs before taking another.';
  end if;
  select * into v_lead from public.field_agent_leads where id = p_lead_id for update;
  if not found or not public.field_agent_lead_offered(v_lead, v_agent) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_TAKEN: This job is no longer available.';
  end if;
  select * into v_settings from public.field_agent_settings where id;
  update public.field_agent_leads
  set status = 'claimed', agent_id = v_agent.id, claimed_at = now(),
      respond_by = now() + make_interval(hours => coalesce(v_settings.lead_response_hours, 4))
  where id = p_lead_id
  returning * into v_lead;
  return public.field_agent_lead_row(v_lead, true);
end;
$$;

-- The agent says what homes they offered the customer. Stops the response clock.
create or replace function public.field_agent_lead_options_sent(p_lead_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_lead public.field_agent_leads%rowtype;
begin
  if v_note is null or char_length(v_note) < 10 or char_length(v_note) > 1000 then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_NOTE: Describe the homes you offered (10 to 1000 characters).';
  end if;
  perform public.field_agent_sweep_leads();
  select * into v_lead from public.field_agent_leads where id = p_lead_id and agent_id = v_agent.id for update;
  if not found or v_lead.status not in ('claimed', 'options_sent') then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_NOT_YOURS: This job is not yours any more.';
  end if;
  update public.field_agent_leads
  set status = 'options_sent', options_note = v_note, options_sent_at = coalesce(options_sent_at, now()), respond_by = null
  where id = p_lead_id
  returning * into v_lead;
  return public.field_agent_lead_row(v_lead, true);
end;
$$;

-- Texts the customer a 4-digit code. 60 seconds between sends, 3 sends per lead.
create or replace function public.field_agent_lead_send_code(p_lead_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_lead public.field_agent_leads%rowtype;
  v_phone text;
  v_code text;
begin
  select * into v_lead from public.field_agent_leads where id = p_lead_id and agent_id = v_agent.id for update;
  if not found or v_lead.status <> 'options_sent' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_NOT_READY: Record the homes you offered before asking for the code.';
  end if;
  select customer_phone into v_phone from public.customer_orders where id = v_lead.order_id;
  if v_phone is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_NO_PHONE: This customer has no phone number. Ask the NewTolet team to confirm the job.';
  end if;
  if v_lead.code_sent_at is not null and v_lead.code_sent_at > now() - interval '60 seconds' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_WAIT: Wait a minute before asking for another code.';
  end if;
  if v_lead.code_sends >= 3 then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_CODE_LIMIT: No more codes can be sent for this job. Ask the NewTolet team to confirm it.';
  end if;

  v_code := lpad(((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 7))::bit(28)::int) % 10000)::text, 4, '0');
  update public.field_agent_leads
  set code_hash = public.field_agent_lead_code_hash(id, v_code), code_sent_at = now(), code_sends = code_sends + 1, code_failed_attempts = 0
  where id = p_lead_id
  returning * into v_lead;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values (format('agent-lead-code:%s:%s', p_lead_id, v_lead.code_sends), v_phone, 'agent_lead_code', jsonb_build_object('code', v_code));

  return jsonb_build_object('lead', public.field_agent_lead_row(v_lead, true), 'sends_left', 3 - v_lead.code_sends);
end;
$$;

-- The agent enters the customer's code. Five wrong tries burn the code.
-- Returns { completed, attempts_left?, lead }.
create or replace function public.field_agent_lead_confirm(p_lead_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_code text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_lead public.field_agent_leads%rowtype;
begin
  select * into v_lead from public.field_agent_leads where id = p_lead_id and agent_id = v_agent.id for update;
  if not found or v_lead.status <> 'options_sent' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_LEAD_NOT_YOURS: This job is not yours any more.';
  end if;
  if v_lead.code_hash is null or v_lead.code_failed_attempts >= 5 or v_lead.code_sent_at < now() - interval '24 hours' then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_OTP_EXPIRED: This code is no longer valid. Ask for a new one.';
  end if;

  if v_lead.code_hash <> public.field_agent_lead_code_hash(v_lead.id, v_code) then
    update public.field_agent_leads set code_failed_attempts = code_failed_attempts + 1 where id = p_lead_id returning * into v_lead;
    -- Returned, not raised: a raise would roll the attempt counter back.
    return jsonb_build_object('completed', false, 'attempts_left', greatest(0, 5 - v_lead.code_failed_attempts),
                              'lead', public.field_agent_lead_row(v_lead, true));
  end if;

  perform public.field_agent_complete_lead(p_lead_id, 'Customer code');
  select * into v_lead from public.field_agent_leads where id = p_lead_id;
  return jsonb_build_object('completed', true, 'lead', public.field_agent_lead_row(v_lead, false));
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Admin lists
-- ---------------------------------------------------------------------------
drop view if exists public.field_agent_leads_admin;
create view public.field_agent_leads_admin with (security_invoker = true) as
select
  l.id, l.order_id, l.district, l.upazila, l.status, l.agent_id, l.opened_at, l.district_wide_at, l.claimed_at,
  l.respond_by, l.options_note, l.options_sent_at, l.completed_at, l.completed_by_label, l.fee_bdt,
  l.cancelled_at, l.cancel_reason, l.code_sent_at, l.code_sends, l.created_by_label, l.created_at, l.updated_at,
  cardinality(l.excluded_agent_ids) as excluded_count,
  o.order_no, o.status as order_status, o.customer_name, o.customer_phone, o.area, o.rooms, o.budget_min, o.budget_max,
  o.move_in_date, o.tenant_type, o.requirement_notes,
  a.full_name as agent_name, a.agent_code, a.phone as agent_phone, a.trust_score as agent_trust_score
from public.field_agent_leads l
join public.customer_orders o on o.id = l.order_id
left join public.field_agents a on a.id = l.agent_id;

revoke all on public.field_agent_leads_admin from public, anon, authenticated;
grant select on public.field_agent_leads_admin to authenticated, service_role;

-- Paid, still-running orders that have no lead yet: an admin picks the place.
drop view if exists public.field_agent_lead_candidates_admin;
create view public.field_agent_lead_candidates_admin with (security_invoker = true) as
select
  o.id, o.order_no, o.status, o.customer_name, o.customer_phone, o.area, o.rooms, o.budget_min, o.budget_max,
  o.move_in_date, o.tenant_type, o.requirement_notes, o.payment_verified_at, o.created_at
from public.customer_orders o
where o.payment_verified_at is not null
  and o.deleted_at is null
  and o.status not in ('COMPLETED', 'CANCELLED', 'REFUNDED', 'REFUND_REQUESTED', 'SELF_SERVICE')
  and not exists (select 1 from public.field_agent_leads l where l.order_id = o.id);

revoke all on public.field_agent_lead_candidates_admin from public, anon, authenticated;
grant select on public.field_agent_lead_candidates_admin to authenticated, service_role;

create or replace function public.field_agent_lead_admin_row(p_lead_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(v) from public.field_agent_leads_admin v where v.id = p_lead_id;
$$;

-- ---------------------------------------------------------------------------
-- 8. Admin functions (orders.manage)
-- ---------------------------------------------------------------------------
create or replace function public.admin_create_field_agent_lead(p_order_id uuid, p_district text, p_upazila text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('orders.manage');
  v_district text := nullif(btrim(coalesce(p_district, '')), '');
  v_upazila text := btrim(coalesce(p_upazila, ''));
  v_order public.customer_orders%rowtype;
  v_id uuid;
  v_audit_id bigint;
begin
  if v_district is null or char_length(v_district) > 60 or char_length(v_upazila) > 60 then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Choose the district the customer wants to live in.';
  end if;
  select * into v_order from public.customer_orders where id = p_order_id and deleted_at is null;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Customer order was not found.';
  end if;
  if v_order.payment_verified_at is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Only a paid order can be sent to field agents.';
  end if;
  if v_order.status in ('COMPLETED', 'CANCELLED', 'REFUNDED', 'REFUND_REQUESTED', 'SELF_SERVICE') then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_VALIDATION: A %s order cannot be sent to field agents.', v_order.status);
  end if;
  v_id := public.field_agent_open_lead(p_order_id, v_district, v_upazila, public.co_admin_label(v_actor));
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_CONFLICT: This order has already been sent to field agents.';
  end if;
  v_audit_id := public.log_admin_action('field_agent.lead_create', 'field_agent_lead', v_id::text, null, null,
    jsonb_build_object('order_no', v_order.order_no, 'district', v_district, 'upazila', v_upazila));
  return jsonb_build_object('row', public.field_agent_lead_admin_row(v_id), 'audit_id', v_audit_id);
end;
$$;

-- p_action:
--   'assign'   give an open or held lead to p_agent_id (any approved agent)
--   'release'  take it off the current agent and back to the pool (they are not offered it again)
--   'cancel'   close it without payment
--   'complete' confirm the job by hand and pay the fee (no customer code)
--   'reopen'   put a cancelled lead back in the pool
create or replace function public.admin_update_field_agent_lead(
  p_lead_id uuid, p_action text, p_reason text default null, p_agent_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('orders.manage');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_label text := public.co_admin_label(v_actor);
  v_lead public.field_agent_leads%rowtype;
  v_agent public.field_agents%rowtype;
  v_settings public.field_agent_settings%rowtype;
  v_audit_id bigint;
begin
  if p_action not in ('assign', 'release', 'cancel', 'complete', 'reopen') then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Unknown action.';
  end if;
  if p_action <> 'assign' and v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required.';
  end if;
  select * into v_lead from public.field_agent_leads where id = p_lead_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Lead was not found.';
  end if;

  if (p_action = 'assign' and v_lead.status not in ('open', 'claimed', 'options_sent'))
     or (p_action = 'release' and v_lead.status not in ('claimed', 'options_sent'))
     or (p_action = 'cancel' and v_lead.status not in ('open', 'claimed', 'options_sent'))
     or (p_action = 'complete' and v_lead.status not in ('claimed', 'options_sent'))
     or (p_action = 'reopen' and v_lead.status <> 'cancelled') then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_INVALID_TRANSITION: A lead that is %s cannot take the action "%s".', v_lead.status, p_action),
      hint = format('entity=field_agent_lead;from=%s;to=%s', v_lead.status, p_action);
  end if;

  if p_action = 'assign' then
    select * into v_agent from public.field_agents where id = p_agent_id;
    if not found or v_agent.status <> 'approved' then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Choose an approved agent.';
    end if;
    if v_lead.agent_id = v_agent.id then
      raise exception using errcode = 'P0001', message = 'ADMIN_CONFLICT: This agent already holds the lead.';
    end if;
    select * into v_settings from public.field_agent_settings where id;
    update public.field_agent_leads
    set status = 'claimed',
        excluded_agent_ids = case when agent_id is not null and not (agent_id = any(excluded_agent_ids))
                                  then excluded_agent_ids || agent_id else excluded_agent_ids end,
        agent_id = v_agent.id, claimed_at = now(),
        respond_by = now() + make_interval(hours => coalesce(v_settings.lead_response_hours, 4)),
        options_note = null, options_sent_at = null, code_hash = null, code_sent_at = null, code_failed_attempts = 0
    where id = p_lead_id;
    begin
      insert into public.sms_outbox (event_key, phone, template, payload)
      values (format('agent-lead-assigned:%s:%s', p_lead_id, floor(extract(epoch from clock_timestamp()))::bigint),
              v_agent.phone, 'agent_lead_assigned', '{}'::jsonb)
      on conflict (event_key) do nothing;
    exception when others then
      raise warning 'field agent assignment sms not queued: %', sqlerrm;
    end;
  elsif p_action = 'release' then
    perform public.field_agent_reopen_lead(p_lead_id, true);
  elsif p_action = 'cancel' then
    update public.field_agent_leads
    set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason, respond_by = null, code_hash = null
    where id = p_lead_id;
  elsif p_action = 'complete' then
    perform public.field_agent_complete_lead(p_lead_id, v_label);
  else
    update public.field_agent_leads set cancelled_at = null, cancel_reason = null where id = p_lead_id;
    perform public.field_agent_reopen_lead(p_lead_id, false);
  end if;

  v_audit_id := public.log_admin_action('field_agent.lead_' || p_action, 'field_agent_lead', p_lead_id::text, v_reason,
    jsonb_build_object('held_by', v_lead.agent_id, 'status', v_lead.status),
    jsonb_build_object('held_by', coalesce(p_agent_id, v_lead.agent_id), 'action', p_action));
  return jsonb_build_object('row', public.field_agent_lead_admin_row(p_lead_id), 'audit_id', v_audit_id);
end;
$$;

-- Also sweeps expired claims, so the list an admin sees is current.
create or replace function public.admin_field_agent_lead_counts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.assert_admin_permission('orders.manage');
  perform public.field_agent_sweep_leads();
  return jsonb_build_object(
    'needs_place', (select count(*) from public.field_agent_lead_candidates_admin),
    'open', (select count(*) from public.field_agent_leads where status = 'open'),
    'in_progress', (select count(*) from public.field_agent_leads where status in ('claimed', 'options_sent')),
    'completed', (select count(*) from public.field_agent_leads where status = 'completed'));
end;
$$;

-- Settings: the phase 2 pair is replaced by versions that also carry the lead rules.
drop function if exists public.admin_update_field_agent_settings(numeric, int);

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
      'house_finding_fee_bdt', s.house_finding_fee_bdt,
      'lead_claim_minutes', s.lead_claim_minutes,
      'lead_response_hours', s.lead_response_hours,
      'updated_at', s.updated_at,
      'unlock_cost_credits', (select greatest(coalesce(c.property_listing, c.contact_view, c.photo_view, 20), 0)
                              from public.credit_settings c where c.id = true))
    from public.field_agent_settings s where s.id);
end;
$$;

-- p_patch keys: unlock_commission_bdt, hold_hours, house_finding_fee_bdt,
-- lead_claim_minutes, lead_response_hours. Missing keys keep their value.
create or replace function public.admin_update_field_agent_settings(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('settings.manage');
  v_before jsonb;
  v_key text;
  v_audit_id bigint;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Nothing to update.';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('unlock_commission_bdt', 'hold_hours', 'house_finding_fee_bdt', 'lead_claim_minutes', 'lead_response_hours') then
      raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: Unknown setting %s.', v_key);
    end if;
  end loop;
  select to_jsonb(s) into v_before from public.field_agent_settings s where s.id for update;
  begin
    update public.field_agent_settings
    set unlock_commission_bdt = coalesce(round((p_patch ->> 'unlock_commission_bdt')::numeric, 2), unlock_commission_bdt),
        hold_hours = coalesce((p_patch ->> 'hold_hours')::int, hold_hours),
        house_finding_fee_bdt = coalesce(round((p_patch ->> 'house_finding_fee_bdt')::numeric, 2), house_finding_fee_bdt),
        lead_claim_minutes = coalesce((p_patch ->> 'lead_claim_minutes')::int, lead_claim_minutes),
        lead_response_hours = coalesce((p_patch ->> 'lead_response_hours')::int, lead_response_hours),
        updated_at = now(), updated_by = v_actor
    where id;
  exception
    when check_violation or invalid_text_representation or numeric_value_out_of_range then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: One of the values is outside its allowed range.';
  end;
  v_audit_id := public.log_admin_action('field_agent.settings', 'field_agent_settings', 'settings', null,
    v_before - 'id' - 'updated_at' - 'updated_by', p_patch);
  return jsonb_build_object('row', public.admin_get_field_agent_settings(), 'audit_id', v_audit_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Admin functions check their own permission; helpers are server-only.
-- ---------------------------------------------------------------------------
revoke all on function public.field_agent_lead_code_hash(uuid, text) from public, anon, authenticated;
revoke all on function public.field_agent_lead_offered(public.field_agent_leads, public.field_agents) from public, anon, authenticated;
revoke all on function public.field_agent_lead_row(public.field_agent_leads, boolean) from public, anon, authenticated;
revoke all on function public.field_agent_notify_lead(uuid) from public, anon, authenticated;
revoke all on function public.field_agent_open_lead(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.field_agent_reopen_lead(uuid, boolean) from public, anon, authenticated;
revoke all on function public.field_agent_sweep_leads() from public, anon, authenticated;
revoke all on function public.field_agent_complete_lead(uuid, text) from public, anon, authenticated;
revoke all on function public.field_agent_lead_from_paid_order() from public, anon, authenticated;
revoke all on function public.field_agent_lead_on_order_closed() from public, anon, authenticated;
revoke all on function public.field_agent_require_active() from public, anon, authenticated;
revoke all on function public.field_agent_lead_admin_row(uuid) from public, anon, authenticated;
grant execute on function public.field_agent_lead_code_hash(uuid, text) to service_role;
grant execute on function public.field_agent_lead_offered(public.field_agent_leads, public.field_agents) to service_role;
grant execute on function public.field_agent_lead_row(public.field_agent_leads, boolean) to service_role;
grant execute on function public.field_agent_notify_lead(uuid) to service_role;
grant execute on function public.field_agent_open_lead(uuid, text, text, text) to service_role;
grant execute on function public.field_agent_reopen_lead(uuid, boolean) to service_role;
grant execute on function public.field_agent_sweep_leads() to service_role;
grant execute on function public.field_agent_complete_lead(uuid, text) to service_role;
grant execute on function public.field_agent_lead_from_paid_order() to service_role;
grant execute on function public.field_agent_lead_on_order_closed() to service_role;
grant execute on function public.field_agent_require_active() to service_role;
grant execute on function public.field_agent_lead_admin_row(uuid) to service_role;

revoke all on function public.field_agent_my_leads() from public, anon;
revoke all on function public.field_agent_claim_lead(uuid) from public, anon;
revoke all on function public.field_agent_lead_options_sent(uuid, text) from public, anon;
revoke all on function public.field_agent_lead_send_code(uuid) from public, anon;
revoke all on function public.field_agent_lead_confirm(uuid, text) from public, anon;
grant execute on function public.field_agent_my_leads() to authenticated, service_role;
grant execute on function public.field_agent_claim_lead(uuid) to authenticated, service_role;
grant execute on function public.field_agent_lead_options_sent(uuid, text) to authenticated, service_role;
grant execute on function public.field_agent_lead_send_code(uuid) to authenticated, service_role;
grant execute on function public.field_agent_lead_confirm(uuid, text) to authenticated, service_role;

revoke all on function public.admin_create_field_agent_lead(uuid, text, text) from public, anon;
revoke all on function public.admin_update_field_agent_lead(uuid, text, text, uuid) from public, anon;
revoke all on function public.admin_field_agent_lead_counts() from public, anon;
revoke all on function public.admin_get_field_agent_settings() from public, anon;
revoke all on function public.admin_update_field_agent_settings(jsonb) from public, anon;
grant execute on function public.admin_create_field_agent_lead(uuid, text, text) to authenticated, service_role;
grant execute on function public.admin_update_field_agent_lead(uuid, text, text, uuid) to authenticated, service_role;
grant execute on function public.admin_field_agent_lead_counts() to authenticated, service_role;
grant execute on function public.admin_get_field_agent_settings() to authenticated, service_role;
grant execute on function public.admin_update_field_agent_settings(jsonb) to authenticated, service_role;

commit;
