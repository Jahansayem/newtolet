-- Field agents, phase 5 of prd-field-agents.md: the automatic trust score and the
-- agent's ad payment link.
--
--   1. field_agent_settings       + trust rules, ad price / commission / length
--   2. trust score                one place changes it (field_agent_adjust_trust); a guard
--                                 on field_agents suspends an agent whose score falls
--                                 below 50; a guard on the ledger delays earnings of an
--                                 agent scoring 50 to 79
--   3. trust events               listing approved / rejected, strike, lead completed,
--                                 customer refund of an unlock
--   4. ad links                   an agent creates a payment link for the owner of one of
--                                 their live listings; when the owner pays, the listing is
--                                 pinned and the agent earns the ad commission
--   5. settings functions         the same pair as before, with the new keys
--
-- Trust rules (PRD section 8). Score 0 to 100, starting at 100:
--   80-100  normal
--   50-79   new earnings wait an extra trust_hold_hours (72) before they are payable
--   < 50    automatic suspension for trust_suspend_days (7); it ends by itself
-- Points (all settings): listing approved +1 (once per listing), listing rejected -5,
-- strike -15, lead completed +3, customer refunded an unlock -5. A lead that expires
-- costs 10 (20261212090000). A fake listing is a rejection plus a strike: -20.
--
-- Ad link. PRD section 3.7 asked for one personal link per agent; a link per listing is
-- used instead, because the payment has to say which home the ad is for. It reuses
-- payment_links (20261119090000): the owner pays through EPS on the public pay page.
-- No QR image is produced; the agent shares the link.
--
-- Requires 20261213090000_field_agent_payouts.sql and 20261119090000_payment_links.sql.
-- Idempotent. Rollback: scripts/deploy/supabase-selfhost/rollback-field-agent-trust-ads.sql
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261214090000_field_agent_trust_ads.sql
-- NOTE: re-running 20261025's EXECUTE sweep would revoke the grants made here;
-- re-apply this file afterwards if that ever happens.

begin;

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------
alter table public.field_agent_settings
  add column if not exists trust_listing_approved int not null default 1 check (trust_listing_approved between 0 and 100),
  add column if not exists trust_listing_rejected int not null default 5 check (trust_listing_rejected between 0 and 100),
  add column if not exists trust_strike int not null default 15 check (trust_strike between 0 and 100),
  add column if not exists trust_lead_completed int not null default 3 check (trust_lead_completed between 0 and 100),
  add column if not exists trust_refund int not null default 5 check (trust_refund between 0 and 100),
  add column if not exists trust_suspend_days int not null default 7 check (trust_suspend_days between 1 and 365),
  add column if not exists trust_hold_hours int not null default 72 check (trust_hold_hours between 0 and 720),
  add column if not exists ad_price_bdt int not null default 50 check (ad_price_bdt between 10 and 100000),
  add column if not exists ad_commission_percent numeric(5,2) not null default 50 check (ad_commission_percent between 0 and 100),
  add column if not exists ad_days int not null default 7 check (ad_days between 1 and 365);

alter table public.field_agent_events drop constraint if exists field_agent_events_kind_check;
alter table public.field_agent_events add constraint field_agent_events_kind_check check (kind in (
  'applied', 'reapplied', 'approved', 'rejected', 'suspended', 'reinstated', 'banned',
  'frozen', 'unfrozen', 'strike', 'suspension_expired', 'lead_expired', 'trust_changed'));

-- ---------------------------------------------------------------------------
-- 2. Trust score
-- ---------------------------------------------------------------------------
-- The only function that should change a score. p_points may be negative.
-- p_reason is one of: listing_approved, listing_rejected, strike, lead_completed, refund.
create or replace function public.field_agent_adjust_trust(p_agent_id uuid, p_points int, p_reason text, p_data jsonb default '{}'::jsonb)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before int;
  v_after int;
begin
  if p_agent_id is null or coalesce(p_points, 0) = 0 then
    return null;
  end if;
  select trust_score into v_before from public.field_agents where id = p_agent_id for update;
  if not found then
    return null;
  end if;
  v_after := least(100, greatest(0, v_before + p_points));
  if v_after = v_before then
    return v_after;
  end if;
  update public.field_agents set trust_score = v_after where id = p_agent_id;
  perform public.field_agent_log_event(p_agent_id, 'trust_changed', p_reason, null, 'System',
    coalesce(p_data, '{}'::jsonb) || jsonb_build_object('change', v_after - v_before, 'score', v_after));
  return v_after;
end;
$$;

-- Whoever lowers a score (the function above, or the lead sweep), an approved agent
-- left below 50 is suspended here, in the same statement.
create or replace function public.field_agents_trust_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days int;
begin
  -- Any loss of points that leaves an approved agent below 50, not only the first crossing:
  -- after a suspension ends the score is still low, and the next loss suspends again.
  if new.trust_score < 50 and new.trust_score < old.trust_score and new.status = 'approved' then
    select trust_suspend_days into v_days from public.field_agent_settings where id;
    new.status := 'suspended';
    new.suspended_until := now() + make_interval(days => coalesce(v_days, 7));
    new.status_reason := 'Trust score fell below 50';
    perform public.field_agent_log_event(new.id, 'suspended', 'Trust score fell below 50', null, 'System',
      jsonb_build_object('days', coalesce(v_days, 7), 'score', new.trust_score));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_field_agents_trust_guard on public.field_agents;
create trigger trg_field_agents_trust_guard
  before update of trust_score on public.field_agents
  for each row execute function public.field_agents_trust_guard();

-- An earning of an agent scoring 50 to 79 becomes payable later.
create or replace function public.field_agent_ledger_trust_hold()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_score int;
  v_hours int;
begin
  if new.amount_bdt <= 0 or new.kind in ('opening', 'adjustment', 'clawback') then
    return new;
  end if;
  select trust_score into v_score from public.field_agents where id = new.agent_id;
  if v_score between 50 and 79 then
    select trust_hold_hours into v_hours from public.field_agent_settings where id;
    new.available_at := new.available_at + make_interval(hours => coalesce(v_hours, 72));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_field_agent_ledger_trust_hold on public.field_agent_ledger;
create trigger trg_field_agent_ledger_trust_hold
  before insert on public.field_agent_ledger
  for each row execute function public.field_agent_ledger_trust_hold();

-- ---------------------------------------------------------------------------
-- 3. Trust events. Each swallows its own errors: a scoring problem must never stop
--    a moderation decision, a lead or a refund.
-- ---------------------------------------------------------------------------
create or replace function public.field_agent_trust_on_listing_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.field_agent_settings%rowtype;
begin
  begin
    select * into v_settings from public.field_agent_settings where id;
    if new.status = 'approved' then
      -- Once per listing, however often it is edited and approved again.
      if not exists (
        select 1 from public.field_agent_events e
        where e.agent_id = new.field_agent_id and e.kind = 'trust_changed' and e.reason = 'listing_approved'
          and e.data ->> 'property_id' = new.id::text
      ) then
        perform public.field_agent_adjust_trust(new.field_agent_id, v_settings.trust_listing_approved, 'listing_approved',
          jsonb_build_object('property_id', new.id, 'property_id_number', new.property_id_number));
      end if;
    elsif new.status = 'rejected' then
      perform public.field_agent_adjust_trust(new.field_agent_id, -v_settings.trust_listing_rejected, 'listing_rejected',
        jsonb_build_object('property_id', new.id, 'property_id_number', new.property_id_number));
    end if;
  exception when others then
    raise warning 'field agent trust not updated for listing %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_properties_field_agent_trust on public.properties;
create trigger trg_properties_field_agent_trust
  after update of status on public.properties
  for each row
  when (new.field_agent_id is not null and new.status is distinct from old.status and new.status in ('approved', 'rejected'))
  execute function public.field_agent_trust_on_listing_status();

create or replace function public.field_agent_trust_on_strike()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_points int;
begin
  begin
    select trust_strike into v_points from public.field_agent_settings where id;
    perform public.field_agent_adjust_trust(new.agent_id, -coalesce(v_points, 15), 'strike', jsonb_build_object('event_id', new.id));
  exception when others then
    raise warning 'field agent trust not updated for strike %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_field_agent_events_strike_trust on public.field_agent_events;
create trigger trg_field_agent_events_strike_trust
  after insert on public.field_agent_events
  for each row
  when (new.kind = 'strike')
  execute function public.field_agent_trust_on_strike();

create or replace function public.field_agent_trust_on_lead_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_points int;
begin
  begin
    select trust_lead_completed into v_points from public.field_agent_settings where id;
    perform public.field_agent_adjust_trust(new.agent_id, coalesce(v_points, 3), 'lead_completed', jsonb_build_object('lead_id', new.id));
  exception when others then
    raise warning 'field agent trust not updated for lead %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_field_agent_leads_trust on public.field_agent_leads;
create trigger trg_field_agent_leads_trust
  after update of status on public.field_agent_leads
  for each row
  when (new.status = 'completed' and old.status is distinct from 'completed' and new.agent_id is not null)
  execute function public.field_agent_trust_on_lead_completed();

create or replace function public.field_agent_trust_on_unlock_refund()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent_id uuid;
  v_points int;
begin
  begin
    select field_agent_id into v_agent_id from public.properties where id = new.property_id;
    if v_agent_id is not null then
      select trust_refund into v_points from public.field_agent_settings where id;
      perform public.field_agent_adjust_trust(v_agent_id, -coalesce(v_points, 5), 'refund',
        jsonb_build_object('property_id', new.property_id, 'reason_code', new.reason_code));
    end if;
  exception when others then
    raise warning 'field agent trust not updated for refund %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_unlock_refund_field_agent_trust on public.contact_unlock_refund_requests;
create trigger trg_unlock_refund_field_agent_trust
  after update of status on public.contact_unlock_refund_requests
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.field_agent_trust_on_unlock_refund();

-- ---------------------------------------------------------------------------
-- 4. Ad links
-- ---------------------------------------------------------------------------
alter table public.payment_links
  add column if not exists field_agent_id uuid references public.field_agents(id) on delete set null,
  add column if not exists ad_property_id uuid references public.properties(id) on delete set null,
  add column if not exists ad_days int;

-- One unpaid ad link per listing.
create unique index if not exists uq_payment_links_active_ad
  on public.payment_links (ad_property_id) where ad_property_id is not null and status = 'ACTIVE';
create index if not exists idx_payment_links_field_agent on public.payment_links (field_agent_id, created_at desc) where field_agent_id is not null;

alter table public.field_agent_ledger
  add column if not exists payment_link_id uuid references public.payment_links(id) on delete set null;
create unique index if not exists uq_field_agent_ledger_ad
  on public.field_agent_ledger (payment_link_id) where payment_link_id is not null and kind = 'ad';

-- The agent's listings that can carry an ad, each with its open or latest ad link.
create or replace function public.field_agent_my_ads()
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
    'price_bdt', v_settings.ad_price_bdt,
    'days', v_settings.ad_days,
    'commission_bdt', round(v_settings.ad_price_bdt * v_settings.ad_commission_percent / 100, 2),
    'listings', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.created_at desc)
      from (
        select p.id, p.property_id_number, p.area, p.state_district, p.created_at,
               case when p.pinned_until > now() then p.pinned_until else null end as ad_until,
               l.code as link_code, l.status as link_status, l.amount_bdt as link_amount_bdt
        from public.properties p
        left join lateral (
          select k.code, k.status, k.amount_bdt from public.payment_links k
          where k.ad_property_id = p.id and k.field_agent_id = v_agent_id and k.status in ('ACTIVE', 'PAID')
          order by (k.status = 'ACTIVE') desc, k.created_at desc
          limit 1
        ) l on true
        where p.field_agent_id = v_agent_id and p.status = 'approved' and coalesce(p.is_active, true) and p.deleted_at is null
        order by p.created_at desc
        limit 100
      ) x), '[]'::jsonb));
end;
$$;

-- Creates (or returns the open) ad payment link for one of the agent's live listings.
create or replace function public.field_agent_create_ad_link(p_property_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent public.field_agents := public.field_agent_require_active();
  v_settings public.field_agent_settings%rowtype;
  v_property public.properties%rowtype;
  v_link public.payment_links%rowtype;
  v_code text;
begin
  select * into v_property from public.properties where id = p_property_id for update;
  if not found or v_property.field_agent_id is distinct from v_agent.id or v_property.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_AD_NOT_YOURS: This is not one of your listings.';
  end if;
  if v_property.status <> 'approved' or not coalesce(v_property.is_active, true) then
    raise exception using errcode = 'P0001', message = 'FIELD_AGENT_AD_NOT_LIVE: Only a live listing can be advertised.';
  end if;

  select * into v_link from public.payment_links where ad_property_id = p_property_id and status = 'ACTIVE';
  if not found then
    select * into v_settings from public.field_agent_settings where id;
    v_code := public.payment_link_new_code();
    -- No customer_phone on purpose: a link with a phone is texted the house-search
    -- payment message (queue_sms_for_payment_link), which is wrong for an ad. The agent
    -- shares this link with the owner themselves.
    insert into public.payment_links (code, amount_bdt, purpose, field_agent_id, ad_property_id, ad_days, created_by_label)
    values (v_code, v_settings.ad_price_bdt,
            format('%s-day ad for listing %s', v_settings.ad_days, v_property.property_id_number),
            v_agent.id, p_property_id, v_settings.ad_days,
            'Agent ' || v_agent.agent_code)
    returning * into v_link;
  end if;
  return jsonb_build_object('code', v_link.code, 'amount_bdt', v_link.amount_bdt, 'days', v_link.ad_days,
                            'property_id', p_property_id, 'status', v_link.status);
end;
$$;

-- Owner paid: the listing is pinned for the ad's length (added to any time left) and
-- the agent earns the commission. Never blocks the payment being recorded.
create or replace function public.field_agent_on_ad_paid()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.field_agent_settings%rowtype;
  v_agent public.field_agents%rowtype;
  v_amount numeric(12,2);
begin
  begin
    update public.properties
    set is_pinned = true,
        pinned_at = coalesce(case when pinned_until > now() then pinned_at else null end, now()),
        pinned_until = greatest(coalesce(pinned_until, now()), now()) + make_interval(days => coalesce(new.ad_days, 7))
    where id = new.ad_property_id;

    select * into v_agent from public.field_agents where id = new.field_agent_id;
    select * into v_settings from public.field_agent_settings where id;
    v_amount := round(new.amount_bdt * v_settings.ad_commission_percent / 100, 2);
    if v_agent.id is not null and v_agent.status = 'approved' and v_amount > 0 then
      insert into public.field_agent_ledger (agent_id, kind, amount_bdt, available_at, property_id, payment_link_id)
      values (v_agent.id, 'ad', v_amount, now() + make_interval(hours => v_settings.hold_hours), new.ad_property_id, new.id)
      on conflict do nothing;
    end if;
  exception when others then
    raise warning 'field agent ad not applied for payment link %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists trg_payment_links_field_agent_ad on public.payment_links;
create trigger trg_payment_links_field_agent_ad
  after update of status on public.payment_links
  for each row
  when (new.status = 'PAID' and old.status is distinct from 'PAID' and new.field_agent_id is not null and new.ad_property_id is not null)
  execute function public.field_agent_on_ad_paid();

-- Same function as in 20261130120000_sms_payment_link.sql, plus: a payment for an ad link
-- gets the ad text. Without this the owner would be told their house-search fee was
-- received.
create or replace function public.queue_sms_for_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
  v_link_id uuid := nullif(to_jsonb(new) ->> 'payment_link_id', '')::uuid;
  v_link_phone text;
  v_ad_days int;
  v_is_ad boolean := false;
begin
  if new.status is distinct from 'credited'
     or (tg_op = 'UPDATE' and old.status is not distinct from 'credited') then
    return new;
  end if;
  -- A bulk status repair of old payments must not text every past customer.
  if new.created_at < now() - interval '30 days' then
    return new;
  end if;

  if v_link_id is not null then
    select l.customer_phone, l.ad_days, l.ad_property_id is not null into v_link_phone, v_ad_days, v_is_ad
    from public.payment_links l where l.id = v_link_id;
  end if;

  v_phone := public.co_try_phone(new.customer_phone);
  if v_phone is null and v_link_id is not null then
    v_phone := public.co_try_phone(v_link_phone);
  end if;
  if v_phone is null and new.user_id is not null then
    select public.co_try_phone(u.phone) into v_phone from public.users u where u.id = new.user_id;
  end if;
  if v_phone is null then
    return new;
  end if;

  insert into public.sms_outbox (event_key, phone, template, payload)
  values ('payment-credited:' || new.id, v_phone,
          case when coalesce(v_is_ad, false) then 'agent_ad_paid' when v_link_id is not null then 'payment_link_paid' else 'payment_credited' end,
          jsonb_build_object('amount', new.amount, 'credits', coalesce(new.credits_to_add, 0), 'days', v_ad_days))
  on conflict (event_key) do nothing;
  return new;
exception when others then
  -- An SMS problem must never block a payment.
  raise warning 'queue_sms_for_payment failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.queue_sms_for_payment() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Settings: same functions as 20261213090000, with the trust and ad rules added.
-- ---------------------------------------------------------------------------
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
    select to_jsonb(s) - 'id' - 'updated_by' - 'last_weekly_batch'
      || jsonb_build_object(
        'unlock_cost_credits', (select greatest(coalesce(c.property_listing, c.contact_view, c.photo_view, 20), 0)
                                from public.credit_settings c where c.id = true))
    from public.field_agent_settings s where s.id);
end;
$$;

-- Every key is a column of field_agent_settings; missing keys keep their value.
create or replace function public.admin_update_field_agent_settings(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.assert_admin_permission('settings.manage');
  v_allowed constant text[] := array[
    'unlock_commission_bdt', 'hold_hours', 'house_finding_fee_bdt', 'lead_claim_minutes', 'lead_response_hours',
    'referral_bonus_bdt', 'referral_l1_percent', 'referral_l2_percent', 'referral_months', 'min_payout_bdt',
    'trust_listing_approved', 'trust_listing_rejected', 'trust_strike', 'trust_lead_completed', 'trust_refund',
    'trust_suspend_days', 'trust_hold_hours', 'ad_price_bdt', 'ad_commission_percent', 'ad_days'];
  v_before jsonb;
  v_next public.field_agent_settings%rowtype;
  v_key text;
  v_audit_id bigint;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Nothing to update.';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if not (v_key = any(v_allowed)) then
      raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: Unknown setting %s.', v_key);
    end if;
  end loop;
  select to_jsonb(s) into v_before from public.field_agent_settings s where s.id for update;
  begin
    -- The patch is laid over the current row; the column types and checks do the validation.
    v_next := jsonb_populate_record(null::public.field_agent_settings, v_before || p_patch);
    v_next.unlock_commission_bdt := round(v_next.unlock_commission_bdt, 2);
    v_next.house_finding_fee_bdt := round(v_next.house_finding_fee_bdt, 2);
    v_next.referral_bonus_bdt := round(v_next.referral_bonus_bdt, 2);
    v_next.min_payout_bdt := round(v_next.min_payout_bdt, 2);
    v_next.id := true;
    v_next.updated_at := now();
    v_next.updated_by := v_actor;
    update public.field_agent_settings s set (
      unlock_commission_bdt, hold_hours, house_finding_fee_bdt, lead_claim_minutes, lead_response_hours,
      referral_bonus_bdt, referral_l1_percent, referral_l2_percent, referral_months, min_payout_bdt,
      trust_listing_approved, trust_listing_rejected, trust_strike, trust_lead_completed, trust_refund,
      trust_suspend_days, trust_hold_hours, ad_price_bdt, ad_commission_percent, ad_days, updated_at, updated_by
    ) = (
      v_next.unlock_commission_bdt, v_next.hold_hours, v_next.house_finding_fee_bdt, v_next.lead_claim_minutes, v_next.lead_response_hours,
      v_next.referral_bonus_bdt, v_next.referral_l1_percent, v_next.referral_l2_percent, v_next.referral_months, v_next.min_payout_bdt,
      v_next.trust_listing_approved, v_next.trust_listing_rejected, v_next.trust_strike, v_next.trust_lead_completed, v_next.trust_refund,
      v_next.trust_suspend_days, v_next.trust_hold_hours, v_next.ad_price_bdt, v_next.ad_commission_percent, v_next.ad_days,
      v_next.updated_at, v_next.updated_by
    ) where s.id;
  exception
    -- Whatever the cast or check that failed, the admin gets one clear message.
    when others then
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
revoke all on function public.field_agent_adjust_trust(uuid, int, text, jsonb) from public, anon, authenticated;
revoke all on function public.field_agents_trust_guard() from public, anon, authenticated;
revoke all on function public.field_agent_ledger_trust_hold() from public, anon, authenticated;
revoke all on function public.field_agent_trust_on_listing_status() from public, anon, authenticated;
revoke all on function public.field_agent_trust_on_strike() from public, anon, authenticated;
revoke all on function public.field_agent_trust_on_lead_completed() from public, anon, authenticated;
revoke all on function public.field_agent_trust_on_unlock_refund() from public, anon, authenticated;
revoke all on function public.field_agent_on_ad_paid() from public, anon, authenticated;
grant execute on function public.field_agent_adjust_trust(uuid, int, text, jsonb) to service_role;
grant execute on function public.field_agents_trust_guard() to service_role;
grant execute on function public.field_agent_ledger_trust_hold() to service_role;
grant execute on function public.field_agent_trust_on_listing_status() to service_role;
grant execute on function public.field_agent_trust_on_strike() to service_role;
grant execute on function public.field_agent_trust_on_lead_completed() to service_role;
grant execute on function public.field_agent_trust_on_unlock_refund() to service_role;
grant execute on function public.field_agent_on_ad_paid() to service_role;

revoke all on function public.field_agent_my_ads() from public, anon;
revoke all on function public.field_agent_create_ad_link(uuid) from public, anon;
grant execute on function public.field_agent_my_ads() to authenticated, service_role;
grant execute on function public.field_agent_create_ad_link(uuid) to authenticated, service_role;

revoke all on function public.admin_get_field_agent_settings() from public, anon;
revoke all on function public.admin_update_field_agent_settings(jsonb) from public, anon;
grant execute on function public.admin_get_field_agent_settings() to authenticated, service_role;
grant execute on function public.admin_update_field_agent_settings(jsonb) to authenticated, service_role;

commit;
