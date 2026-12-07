-- Field agents, phase 4 of prd-field-agents.md: payouts, referral earnings and the
-- move of old Earn Money balances into the agent ledger.
--
--   1. permission agents.payouts     (super_admin, finance)
--   2. field_agent_settings          + referral bonus, level 1 / level 2 percent, months
--                                    the percentages run, minimum payout, last weekly batch
--   3. field_agent_payouts           one row per withdrawal: requested -> paid | rejected
--   4. field_agent_ledger            + payout_id (which payout pays an entry),
--                                    source_entry_id / source_agent_id (what a referral
--                                    row was earned from)
--   5. field_agent_balances(), field_agent_reverse_entry()   payout- and referral-aware
--   6. referral trigger              every listing-unlock, house-finding or ad earning of
--                                    a referred agent pays the referral bonus (once) and
--                                    the level 1 / level 2 percentages
--   7. Earn Money carry-over         an approved agent's old referral balance becomes an
--                                    'opening' ledger entry
--   8. agent functions               request a payout, my payouts, my referrals
--   9. field_agent_payouts_admin + admin functions   pay with TrxID, reject, weekly batch
--
-- A payout always pays the agent's whole Payable balance: creating one reserves every
-- payable ledger entry (payout_id), marking it paid stamps them (paid_at), rejecting it
-- releases them. A balance is never paid without a TrxID (PRD rule R11).
--
-- Weekly batch (PRD section 6): there is no scheduler, so the batch for the week is
-- created the first time finance opens the Payouts section on or after Thursday
-- (Asia/Dhaka), or when they press "Create batch now".
--
-- Earn Money: nothing in this database creates referral_earnings rows any more, so the
-- old program earns nothing new. Its tables, its admin tab and the old withdrawal flow
-- are left untouched for users who never become agents. For an agent, the old balance
-- (same formula as create_withdrawal_request) is moved once, at approval, and the old
-- rows are marked 'reversed' so the money cannot be withdrawn twice.
--
-- Requires 20261212090000_field_agent_leads.sql.
-- Idempotent. Rollback: scripts/deploy/supabase-selfhost/rollback-field-agent-payouts.sql
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261213090000_field_agent_payouts.sql
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.

begin;

-- ---------------------------------------------------------------------------
-- 1. Permission. Keep identical to ROLE_PERMISSIONS in src/lib/adminPermissions.js.
-- ---------------------------------------------------------------------------
insert into public.admin_role_permissions (role, permission) values
  ('super_admin', 'agents.payouts'),
  ('finance', 'agents.payouts')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Settings
-- ---------------------------------------------------------------------------
alter table public.field_agent_settings
  add column if not exists referral_bonus_bdt numeric(10,2) not null default 50 check (referral_bonus_bdt between 0 and 10000),
  add column if not exists referral_l1_percent numeric(5,2) not null default 5 check (referral_l1_percent between 0 and 50),
  add column if not exists referral_l2_percent numeric(5,2) not null default 2 check (referral_l2_percent between 0 and 50),
  -- Months, counted from the referred agent's approval, during which the percentages are paid.
  add column if not exists referral_months int not null default 6 check (referral_months between 0 and 120),
  add column if not exists min_payout_bdt numeric(10,2) not null default 200 check (min_payout_bdt between 1 and 100000),
  -- The Thursday (Asia/Dhaka) of the last week a batch was created for.
  add column if not exists last_weekly_batch date;

-- ---------------------------------------------------------------------------
-- 3. Payouts
-- ---------------------------------------------------------------------------
create table if not exists public.field_agent_payouts (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.field_agents(id) on delete restrict,
  amount_bdt numeric(12,2) not null check (amount_bdt > 0),
  status text not null default 'requested' check (status in ('requested', 'paid', 'rejected')),
  source text not null check (source in ('request', 'weekly')),
  -- Where the money goes, copied from the agent when the payout is created.
  payout_method text not null check (payout_method in ('bkash', 'nagad')),
  payout_number text not null,
  trx_id text,
  reject_reason text,
  requested_at timestamptz not null default now(),
  paid_at timestamptz,
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_by_label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'paid' or (trx_id is not null and paid_at is not null))
);

-- One open payout per agent; one TrxID pays one payout.
create unique index if not exists uq_field_agent_payouts_open on public.field_agent_payouts (agent_id) where status = 'requested';
create unique index if not exists uq_field_agent_payouts_trx on public.field_agent_payouts (upper(trx_id)) where trx_id is not null;
create index if not exists idx_field_agent_payouts_status on public.field_agent_payouts (status, requested_at desc);
create index if not exists idx_field_agent_payouts_agent on public.field_agent_payouts (agent_id, requested_at desc);

drop trigger if exists trg_field_agent_payouts_set_updated_at on public.field_agent_payouts;
create trigger trg_field_agent_payouts_set_updated_at
  before update on public.field_agent_payouts
  for each row execute function public.set_updated_at();

alter table public.field_agent_payouts enable row level security;
revoke all on public.field_agent_payouts from public, anon, authenticated;
grant all on public.field_agent_payouts to service_role;
grant select on public.field_agent_payouts to authenticated;

drop policy if exists field_agent_payouts_admin_read on public.field_agent_payouts;
create policy field_agent_payouts_admin_read on public.field_agent_payouts
  for select to authenticated
  using ((select public.admin_has_permission('agents.view')));

-- ---------------------------------------------------------------------------
-- 4. Ledger links
-- ---------------------------------------------------------------------------
alter table public.field_agent_ledger
  add column if not exists payout_id uuid references public.field_agent_payouts(id) on delete set null,
  add column if not exists source_entry_id bigint references public.field_agent_ledger(id) on delete set null,
  add column if not exists source_agent_id uuid references public.field_agents(id) on delete set null;

create index if not exists idx_field_agent_ledger_payout on public.field_agent_ledger (payout_id) where payout_id is not null;
create index if not exists idx_field_agent_ledger_source on public.field_agent_ledger (source_entry_id) where source_entry_id is not null;
-- One referral row of each kind per source earning, and one live bonus per referred agent.
create unique index if not exists uq_field_agent_ledger_referral
  on public.field_agent_ledger (source_entry_id, kind) where source_entry_id is not null and kind in ('referral_l1', 'referral_l2');
create unique index if not exists uq_field_agent_ledger_referral_bonus
  on public.field_agent_ledger (source_agent_id) where kind = 'referral_bonus' and voided_at is null;
-- One opening balance per agent.
create unique index if not exists uq_field_agent_ledger_opening
  on public.field_agent_ledger (agent_id) where kind = 'opening';

-- ---------------------------------------------------------------------------
-- 5. Balances and reversal
-- ---------------------------------------------------------------------------
-- { pending, payable, requested, paid }. "requested" is money reserved by an open payout;
-- it is no longer payable but not yet paid.
create or replace function public.field_agent_balances(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'pending', coalesce(sum(amount_bdt) filter (where paid_at is null and payout_id is null and available_at > now()), 0),
    'payable', coalesce(sum(amount_bdt) filter (where paid_at is null and payout_id is null and available_at <= now()), 0),
    'requested', coalesce(sum(amount_bdt) filter (where paid_at is null and payout_id is not null), 0),
    'paid', coalesce(sum(amount_bdt) filter (where paid_at is not null), 0))
  from public.field_agent_ledger
  where agent_id = p_agent_id and voided_at is null;
$$;

-- Takes one earning back, and with it the referral rows it produced.
--   unpaid, not in a payout   voided
--   reserved by an open payout   voided and the payout shrinks by that amount (a payout
--                                left with nothing is rejected)
--   already paid              a negative clawback row, payable at once
create or replace function public.field_agent_reverse_entry(p_entry_id bigint, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry public.field_agent_ledger%rowtype;
  v_child bigint;
  v_left numeric;
begin
  select * into v_entry from public.field_agent_ledger where id = p_entry_id for update;
  if not found or v_entry.voided_at is not null or v_entry.amount_bdt <= 0 then
    return;
  end if;

  if v_entry.paid_at is not null then
    insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, property_id, reverses_id, note)
    values (v_entry.agent_id, 'clawback', -v_entry.amount_bdt, now(), v_entry.property_id, v_entry.id, p_reason)
    on conflict (reverses_id) do nothing;
  else
    update public.field_agent_ledger set voided_at = now(), void_reason = p_reason, payout_id = null where id = p_entry_id;
    if v_entry.payout_id is not null then
      select coalesce(sum(amount_bdt), 0) into v_left
      from public.field_agent_ledger where payout_id = v_entry.payout_id and voided_at is null;
      if v_left > 0 then
        update public.field_agent_payouts set amount_bdt = v_left where id = v_entry.payout_id and status = 'requested';
      else
        update public.field_agent_ledger set payout_id = null where payout_id = v_entry.payout_id;
        update public.field_agent_payouts
        set status = 'rejected', reject_reason = 'Nothing left to pay after an earning was taken back: ' || p_reason, reviewed_by_label = 'System'
        where id = v_entry.payout_id and status = 'requested';
      end if;
    end if;
  end if;

  for v_child in
    select id from public.field_agent_ledger where source_entry_id = p_entry_id and voided_at is null and amount_bdt > 0
  loop
    perform public.field_agent_reverse_entry(v_child, p_reason);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Referral earnings. Paid by the platform on top of the earner's amount, never
--    deducted from it. The upline must be approved at that moment to be paid.
--    Failures are logged and swallowed: a referral problem must not undo an earning.
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_pay_referrals()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.field_agent_settings%rowtype;
  v_earner public.field_agents%rowtype;
  v_l1 public.field_agents%rowtype;
  v_l2 public.field_agents%rowtype;
  v_in_window boolean;
  v_amount numeric(12,2);
begin
  if new.kind not in ('unlock', 'house_finding', 'ad') or new.amount_bdt <= 0 or new.voided_at is not null then
    return new;
  end if;
  begin
    select * into v_earner from public.field_agents where id = new.agent_id;
    if v_earner.referred_by is null then
      return new;
    end if;
    select * into v_l1 from public.field_agents where id = v_earner.referred_by;
    if not found then
      return new;
    end if;
    select * into v_settings from public.field_agent_settings where id;
    v_in_window := v_settings.referral_months = 0
      or coalesce(v_earner.approved_at, now()) + make_interval(months => v_settings.referral_months) > now();

    if v_l1.status = 'approved' then
      -- Once per referred agent: their first real earning.
      if v_settings.referral_bonus_bdt > 0 then
        insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, source_entry_id, source_agent_id)
        values (v_l1.id, 'referral_bonus', v_settings.referral_bonus_bdt, new.available_at, new.id, v_earner.id)
        on conflict do nothing;
      end if;
      v_amount := round(new.amount_bdt * v_settings.referral_l1_percent / 100, 2);
      if v_in_window and v_amount > 0 then
        insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, source_entry_id, source_agent_id)
        values (v_l1.id, 'referral_l1', v_amount, new.available_at, new.id, v_earner.id)
        on conflict do nothing;
      end if;
    end if;

    if v_l1.referred_by is not null and v_in_window then
      select * into v_l2 from public.field_agents where id = v_l1.referred_by;
      v_amount := round(new.amount_bdt * v_settings.referral_l2_percent / 100, 2);
      if found and v_l2.status = 'approved' and v_l2.id <> v_earner.id and v_amount > 0 then
        insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, source_entry_id, source_agent_id)
        values (v_l2.id, 'referral_l2', v_amount, new.available_at, new.id, v_earner.id)
        on conflict do nothing;
      end if;
    end if;
  exception when others then
    raise warning 'field agent referral earnings not recorded for ledger entry %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_field_agent_ledger_referrals on public.field_agent_ledger;
create trigger trg_field_agent_ledger_referrals
  after insert on public.field_agent_ledger
  for each row execute function public.field_agent_pay_referrals();

-- ---------------------------------------------------------------------------
-- 7. Earn Money carry-over
-- ---------------------------------------------------------------------------
-- Moves the agent's remaining Earn Money balance into the ledger, once. Returns the
-- amount moved (0 when there was nothing or it was done before).
create or replace function public.field_agent_carry_legacy_balance(p_agent_id uuid)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_balance numeric(12,2);
  v_entry_id bigint;
begin
  select user_id into v_user_id from public.field_agents where id = p_agent_id;
  if v_user_id is null or exists (select 1 from public.field_agent_ledger where agent_id = p_agent_id and kind = 'opening') then
    return 0;
  end if;
  -- Same formula as create_withdrawal_request().
  select greatest(0,
      coalesce((select sum(commission_amount) from public.referral_earnings
                where referrer_user_id = v_user_id and status <> 'reversed'), 0)
    - coalesce((select sum(amount) from public.withdrawal_requests
                where user_id = v_user_id and status in ('requested', 'approved', 'paid')), 0))
  into v_balance;
  if v_balance <= 0 then
    return 0;
  end if;

  insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, note)
  values (p_agent_id, 'opening', v_balance, now(), 'Earn Money balance moved to the agent wallet')
  on conflict do nothing
  returning id into v_entry_id;
  if v_entry_id is null then
    return 0;
  end if;

  -- The old balance is now zero, so the old withdrawal form cannot pay it again. Old
  -- withdrawals keep their rows; the earnings keep theirs with a note of where they went.
  update public.referral_earnings
  set status = 'reversed',
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'moved_to_field_agent_ledger', v_entry_id, 'previous_status', status, 'moved_at', now())
  where referrer_user_id = v_user_id and status <> 'reversed';

  -- The audit row is a courtesy; the move itself must not depend on it.
  begin
    perform public.log_admin_action('field_agent.legacy_balance_moved', 'field_agent', p_agent_id::text, null, null,
      jsonb_build_object('amount_bdt', v_balance, 'ledger_entry_id', v_entry_id));
  exception when others then
    raise warning 'audit row not written for moved Earn Money balance of %: %', p_agent_id, sqlerrm;
  end;
  return v_balance;
end;
$$;

create or replace function public.field_agent_on_approved()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.field_agent_carry_legacy_balance(new.id);
  exception when others then
    raise warning 'Earn Money balance not moved for field agent %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_field_agents_on_approved on public.field_agents;
create trigger trg_field_agents_on_approved
  after update of status on public.field_agents
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.field_agent_on_approved();

-- Agents approved before this migration.
do $$
declare
  v_id uuid;
begin
  for v_id in select id from public.field_agents where status = 'approved' loop
    perform public.field_agent_carry_legacy_balance(v_id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Payout core
-- ---------------------------------------------------------------------------
-- Reserves the agent's whole Payable balance in a new payout. Returns the payout id, or
-- null when the agent is not eligible: not approved, balance frozen, a payout already
-- open, or less than the minimum payable.
create or replace function public.field_agent_open_payout(p_agent_id uuid, p_source text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents%rowtype;
  v_settings public.field_agent_settings%rowtype;
  v_amount numeric(12,2);
  v_id uuid;
begin
  select * into v_agent from public.field_agents where id = p_agent_id for update;
  if not found or v_agent.status <> 'approved' or v_agent.balance_frozen then
    return null;
  end if;
  if exists (select 1 from public.field_agent_payouts where agent_id = p_agent_id and status = 'requested') then
    return null;
  end if;
  select * into v_settings from public.field_agent_settings where id;
  select coalesce(sum(amount_bdt), 0) into v_amount
  from public.field_agent_ledger
  where agent_id = p_agent_id and voided_at is null and paid_at is null and payout_id is null and available_at <= now();
  if v_amount < v_settings.min_payout_bdt then
    return null;
  end if;

  insert into public.field_agent_payouts (agent_id, amount_bdt, source, payout_method, payout_number)
  values (p_agent_id, v_amount, p_source, v_agent.payout_method, v_agent.payout_number)
  returning id into v_id;
  update public.field_agent_ledger set payout_id = v_id
  where agent_id = p_agent_id and voided_at is null and paid_at is null and payout_id is null and available_at <= now();
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Agent functions
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_request_payout()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_settings public.field_agent_settings%rowtype;
  v_payable numeric;
  v_id uuid;
begin
  if v_agent.balance_frozen then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PAYOUT_FROZEN: Your balance is on hold. Contact the NewTolet team.';
  end if;
  if exists (select 1 from public.field_agent_payouts where agent_id = v_agent.id and status = 'requested') then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PAYOUT_OPEN: You already have a withdrawal waiting to be paid.';
  end if;
  select * into v_settings from public.field_agent_settings where id;
  v_payable := (public.field_agent_balances(v_agent.id) ->> 'payable')::numeric;
  if v_payable < v_settings.min_payout_bdt then
    raise exception using errcode = 'P0001',
      message = format('FIELD_AGENT_PAYOUT_MIN: You can withdraw once your payable balance reaches %s BDT.', v_settings.min_payout_bdt);
  end if;
  v_id := public.field_agent_open_payout(v_agent.id, 'request');
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_PAYOUT_OPEN: You already have a withdrawal waiting to be paid.';
  end if;
  return (select to_jsonb(p) - 'reviewed_by' - 'reviewed_by_label' from public.field_agent_payouts p where p.id = v_id);
end;
$$;

-- { min_payout_bdt, payouts: newest 20 }
create or replace function public.field_agent_my_payouts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_agent_id uuid := public.field_agent_require_self();
begin
  return jsonb_build_object(
    'min_payout_bdt', (select min_payout_bdt from public.field_agent_settings where id),
    'payouts', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.requested_at desc)
      from (
        select p.id, p.amount_bdt, p.status, p.source, p.payout_method, p.payout_number, p.trx_id, p.reject_reason,
               p.requested_at, p.paid_at
        from public.field_agent_payouts p
        where p.agent_id = v_agent_id
        order by p.requested_at desc
        limit 20
      ) x), '[]'::jsonb));
end;
$$;

-- Agents I referred and what each has earned me. Only the first name is shown.
create or replace function public.field_agent_my_referrals()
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
    'bonus_bdt', v_settings.referral_bonus_bdt,
    'l1_percent', v_settings.referral_l1_percent,
    'l2_percent', v_settings.referral_l2_percent,
    'months', v_settings.referral_months,
    'earned_bdt', coalesce((
      select sum(g.amount_bdt) from public.field_agent_ledger g
      where g.agent_id = v_agent_id and g.voided_at is null and g.kind in ('referral_bonus', 'referral_l1', 'referral_l2')), 0),
    'referred', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.joined_at desc)
      from (
        select split_part(c.full_name, ' ', 1) as first_name, c.status, c.created_at as joined_at,
               coalesce((select sum(g.amount_bdt) from public.field_agent_ledger g
                         where g.agent_id = v_agent_id and g.source_agent_id = c.id and g.voided_at is null), 0) as earned_bdt
        from public.field_agents c
        where c.referred_by = v_agent_id
        order by c.created_at desc
        limit 100
      ) x), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Admin
-- ---------------------------------------------------------------------------
drop view if exists public.field_agent_payouts_admin;
create view public.field_agent_payouts_admin with (security_invoker = true) as
select
  p.*,
  a.full_name as agent_name,
  a.agent_code,
  a.phone as agent_phone,
  a.status as agent_status,
  a.balance_frozen as agent_balance_frozen,
  a.trust_score as agent_trust_score,
  (select count(*) from public.field_agent_ledger g where g.payout_id = p.id and g.voided_at is null)::int as entries
from public.field_agent_payouts p
join public.field_agents a on a.id = p.agent_id;

revoke all on public.field_agent_payouts_admin from public, anon, authenticated;
grant select on public.field_agent_payouts_admin to authenticated, service_role;

create or replace function public.field_agent_payout_admin_row(p_payout_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(v) from public.field_agent_payouts_admin v where v.id = p_payout_id;
$$;

-- p_decision 'paid' needs the bKash / Nagad TrxID of the transfer already sent;
-- 'rejected' needs a reason and puts the money back in the agent's Payable balance.
create or replace function public.admin_review_field_agent_payout(
  p_payout_id uuid, p_decision text, p_trx_id text default null, p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.payouts');
  v_trx text := upper(nullif(regexp_replace(coalesce(p_trx_id, ''), '\s', '', 'g'), ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_payout public.field_agent_payouts%rowtype;
  v_agent public.field_agents%rowtype;
  v_audit_id bigint;
begin
  if p_decision not in ('paid', 'rejected') then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Choose paid or rejected.';
  end if;
  select * into v_payout from public.field_agent_payouts where id = p_payout_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADMIN_NOT_FOUND: Payout was not found.';
  end if;
  if v_payout.status <> 'requested' then
    raise exception using errcode = 'P0001',
      message = format('ADMIN_INVALID_TRANSITION: This payout is already %s.', v_payout.status),
      hint = format('entity=field_agent_payout;from=%s;to=%s', v_payout.status, p_decision);
  end if;
  select * into v_agent from public.field_agents where id = v_payout.agent_id;

  if p_decision = 'paid' then
    if v_trx is null or v_trx !~ '^[A-Z0-9]{6,40}$' then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Enter the TrxID of the transfer (6 to 40 letters and digits).';
    end if;
    if exists (select 1 from public.field_agent_payouts where upper(trx_id) = v_trx) then
      raise exception using errcode = 'P0001', message = 'ADMIN_CONFLICT: This TrxID is already recorded on another payout.';
    end if;
    if v_agent.balance_frozen or v_agent.status = 'banned' then
      raise exception using errcode = 'P0001',
        message = 'ADMIN_CONFLICT: This agent''s balance is frozen. Release it first, or reject the payout.';
    end if;
    update public.field_agent_payouts
    set status = 'paid', trx_id = v_trx, paid_at = now(), reviewed_by = v_actor, reviewed_by_label = public.co_admin_label(v_actor)
    where id = p_payout_id;
    update public.field_agent_ledger set paid_at = now() where payout_id = p_payout_id and voided_at is null;
    begin
      insert into public.sms_outbox (event_key, phone, template, payload)
      values (format('agent-payout:%s', p_payout_id), v_agent.phone, 'agent_payout_paid',
              jsonb_build_object('amount', v_payout.amount_bdt, 'trx', v_trx))
      on conflict (event_key) do nothing;
    exception when others then
      raise warning 'field agent payout sms not queued: %', sqlerrm;
    end;
  else
    if v_reason is null then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: A reason is required to reject. The agent sees it.';
    end if;
    update public.field_agent_ledger set payout_id = null where payout_id = p_payout_id;
    update public.field_agent_payouts
    set status = 'rejected', reject_reason = v_reason, reviewed_by = v_actor, reviewed_by_label = public.co_admin_label(v_actor)
    where id = p_payout_id;
  end if;

  v_audit_id := public.log_admin_action('field_agent.payout_' || p_decision, 'field_agent_payout', p_payout_id::text, v_reason,
    jsonb_build_object('status', 'requested'),
    jsonb_build_object('status', p_decision, 'amount_bdt', v_payout.amount_bdt, 'trx_id', v_trx),
    jsonb_build_object('field_agent_id', v_payout.agent_id));
  return jsonb_build_object('row', public.field_agent_payout_admin_row(p_payout_id), 'audit_id', v_audit_id);
end;
$$;

-- Creates a payout for every eligible agent. Without p_force it only runs once per
-- week, on or after Thursday (Asia/Dhaka). Returns { created, ran, week }.
create or replace function public.admin_run_field_agent_weekly_batch(p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('agents.payouts');
  v_today date := (now() at time zone 'Asia/Dhaka')::date;
  -- isodow: Monday = 1 ... Thursday = 4.
  v_thursday date := v_today - ((extract(isodow from v_today)::int - 4 + 7) % 7);
  v_last date;
  v_id uuid;
  v_created int := 0;
begin
  select last_weekly_batch into v_last from public.field_agent_settings where id for update;
  if not coalesce(p_force, false) and v_last is not null and v_last >= v_thursday then
    return jsonb_build_object('created', 0, 'ran', false, 'week', v_thursday);
  end if;
  for v_id in select id from public.field_agents where status = 'approved' and not balance_frozen order by approved_at loop
    if public.field_agent_open_payout(v_id, 'weekly') is not null then
      v_created := v_created + 1;
    end if;
  end loop;
  update public.field_agent_settings set last_weekly_batch = v_thursday where id;
  perform public.log_admin_action('field_agent.weekly_batch', 'field_agent_payout', v_thursday::text, null, null,
    jsonb_build_object('created', v_created, 'forced', coalesce(p_force, false)));
  return jsonb_build_object('created', v_created, 'ran', true, 'week', v_thursday);
end;
$$;

create or replace function public.admin_field_agent_payout_counts()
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
      'requested', count(*) filter (where status = 'requested'),
      'requested_bdt', coalesce(sum(amount_bdt) filter (where status = 'requested'), 0),
      'paid_7d', count(*) filter (where status = 'paid' and paid_at > now() - interval '7 days'),
      'paid_7d_bdt', coalesce(sum(amount_bdt) filter (where status = 'paid' and paid_at > now() - interval '7 days'), 0),
      'paid_bdt', coalesce(sum(amount_bdt) filter (where status = 'paid'), 0),
      'last_weekly_batch', (select last_weekly_batch from public.field_agent_settings where id))
    from public.field_agent_payouts);
end;
$$;

-- Settings: same functions as 20261212090000, with the referral and payout rules added.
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
      'referral_bonus_bdt', s.referral_bonus_bdt,
      'referral_l1_percent', s.referral_l1_percent,
      'referral_l2_percent', s.referral_l2_percent,
      'referral_months', s.referral_months,
      'min_payout_bdt', s.min_payout_bdt,
      'updated_at', s.updated_at,
      'unlock_cost_credits', (select greatest(coalesce(c.property_listing, c.contact_view, c.photo_view, 20), 0)
                              from public.credit_settings c where c.id = true))
    from public.field_agent_settings s where s.id);
end;
$$;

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
    if v_key not in ('unlock_commission_bdt', 'hold_hours', 'house_finding_fee_bdt', 'lead_claim_minutes', 'lead_response_hours',
                     'referral_bonus_bdt', 'referral_l1_percent', 'referral_l2_percent', 'referral_months', 'min_payout_bdt') then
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
        referral_bonus_bdt = coalesce(round((p_patch ->> 'referral_bonus_bdt')::numeric, 2), referral_bonus_bdt),
        referral_l1_percent = coalesce(round((p_patch ->> 'referral_l1_percent')::numeric, 2), referral_l1_percent),
        referral_l2_percent = coalesce(round((p_patch ->> 'referral_l2_percent')::numeric, 2), referral_l2_percent),
        referral_months = coalesce((p_patch ->> 'referral_months')::int, referral_months),
        min_payout_bdt = coalesce(round((p_patch ->> 'min_payout_bdt')::numeric, 2), min_payout_bdt),
        updated_at = now(), updated_by = v_actor
    where id;
  exception
    when check_violation or invalid_text_representation or numeric_value_out_of_range then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: One of the values is outside its allowed range.';
  end;
  v_audit_id := public.log_admin_action('field_agent.settings', 'field_agent_settings', 'settings', null,
    v_before - 'id' - 'updated_at' - 'updated_by' - 'last_weekly_batch', p_patch);
  return jsonb_build_object('row', public.admin_get_field_agent_settings(), 'audit_id', v_audit_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Admin functions check their own permission; helpers are server-only.
-- ---------------------------------------------------------------------------
revoke all on function public.field_agent_pay_referrals() from public, anon, authenticated;
revoke all on function public.field_agent_carry_legacy_balance(uuid) from public, anon, authenticated;
revoke all on function public.field_agent_on_approved() from public, anon, authenticated;
revoke all on function public.field_agent_open_payout(uuid, text) from public, anon, authenticated;
revoke all on function public.field_agent_payout_admin_row(uuid) from public, anon, authenticated;
grant execute on function public.field_agent_pay_referrals() to service_role;
grant execute on function public.field_agent_carry_legacy_balance(uuid) to service_role;
grant execute on function public.field_agent_on_approved() to service_role;
grant execute on function public.field_agent_open_payout(uuid, text) to service_role;
grant execute on function public.field_agent_payout_admin_row(uuid) to service_role;

revoke all on function public.field_agent_request_payout() from public, anon;
revoke all on function public.field_agent_my_payouts() from public, anon;
revoke all on function public.field_agent_my_referrals() from public, anon;
grant execute on function public.field_agent_request_payout() to authenticated, service_role;
grant execute on function public.field_agent_my_payouts() to authenticated, service_role;
grant execute on function public.field_agent_my_referrals() to authenticated, service_role;

revoke all on function public.admin_review_field_agent_payout(uuid, text, text, text) from public, anon;
revoke all on function public.admin_run_field_agent_weekly_batch(boolean) from public, anon;
revoke all on function public.admin_field_agent_payout_counts() from public, anon;
grant execute on function public.admin_review_field_agent_payout(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.admin_run_field_agent_weekly_batch(boolean) to authenticated, service_role;
grant execute on function public.admin_field_agent_payout_counts() to authenticated, service_role;

commit;
