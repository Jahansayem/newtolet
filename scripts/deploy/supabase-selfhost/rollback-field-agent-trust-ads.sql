-- Revert of supabase/migrations/20261214090000_field_agent_trust_ads.sql.
-- Drops the trust and ad functions and triggers, the ad columns on payment_links, the
-- ledger link and the trust / ad settings. Phases 1 to 4 stay. Trust scores keep the
-- values they have; they simply stop changing by themselves.
--
-- Ad links already created stay as ordinary payment links (an unpaid one can still be
-- paid, but no longer pins the listing or pays the agent: cancel them first in the
-- admin Payment links tab). Listings already pinned stay pinned until their time runs out.
--
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-field-agent-trust-ads.sql
--
-- REQUIRED afterwards (all idempotent):
--   * re-apply supabase/migrations/20261130120000_sms_payment_link.sql: it restores
--     queue_sms_for_payment() without the ad text (the version left here names a
--     dropped column and would silently stop payment texts);
--   * re-apply supabase/migrations/20261213090000_field_agent_payouts.sql: it restores
--     the two settings functions without the trust and ad keys.

begin;

drop trigger if exists trg_payment_links_field_agent_ad on public.payment_links;
drop trigger if exists trg_unlock_refund_field_agent_trust on public.contact_unlock_refund_requests;
drop trigger if exists trg_field_agent_leads_trust on public.field_agent_leads;
drop trigger if exists trg_field_agent_events_strike_trust on public.field_agent_events;
drop trigger if exists trg_properties_field_agent_trust on public.properties;
drop trigger if exists trg_field_agent_ledger_trust_hold on public.field_agent_ledger;
drop trigger if exists trg_field_agents_trust_guard on public.field_agents;

drop function if exists public.field_agent_on_ad_paid();
drop function if exists public.field_agent_create_ad_link(uuid);
drop function if exists public.field_agent_my_ads();
drop function if exists public.field_agent_trust_on_unlock_refund();
drop function if exists public.field_agent_trust_on_lead_completed();
drop function if exists public.field_agent_trust_on_strike();
drop function if exists public.field_agent_trust_on_listing_status();
drop function if exists public.field_agent_ledger_trust_hold();
drop function if exists public.field_agents_trust_guard();
drop function if exists public.field_agent_adjust_trust(uuid, int, text, jsonb);
-- Replaced, not dropped for good: the re-applied migrations create them again.
drop function if exists public.admin_update_field_agent_settings(jsonb);
drop function if exists public.admin_get_field_agent_settings();
-- queue_sms_for_payment() is NOT dropped (a trigger on payment_transactions uses it);
-- re-applying 20261130120000 replaces its body.

drop index if exists public.uq_field_agent_ledger_ad;
alter table public.field_agent_ledger drop column if exists payment_link_id;

drop index if exists public.idx_payment_links_field_agent;
drop index if exists public.uq_payment_links_active_ad;
alter table public.payment_links
  drop column if exists field_agent_id,
  drop column if exists ad_property_id,
  drop column if exists ad_days;

alter table public.field_agent_settings
  drop column if exists trust_listing_approved,
  drop column if exists trust_listing_rejected,
  drop column if exists trust_strike,
  drop column if exists trust_lead_completed,
  drop column if exists trust_refund,
  drop column if exists trust_suspend_days,
  drop column if exists trust_hold_hours,
  drop column if exists ad_price_bdt,
  drop column if exists ad_commission_percent,
  drop column if exists ad_days;

delete from public.field_agent_events where kind = 'trust_changed';
alter table public.field_agent_events drop constraint if exists field_agent_events_kind_check;
alter table public.field_agent_events add constraint field_agent_events_kind_check check (kind in (
  'applied', 'reapplied', 'approved', 'rejected', 'suspended', 'reinstated', 'banned',
  'frozen', 'unfrozen', 'strike', 'suspension_expired', 'lead_expired'));

delete from public.sms_outbox where template = 'agent_ad_paid' and status = 'pending';

commit;
