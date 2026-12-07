-- Revert of supabase/migrations/20261212090000_field_agent_leads.sql.
-- Drops the lead functions, both order triggers, the two admin views, the leads
-- table, the ledger link and the three lead settings. Phases 1 and 2 stay.
--
-- WARNING: this deletes every lead. House-finding earnings already in the ledger
-- stay, but lose the link to their lead. Take a dump first if any lead exists:
--   ssh root@HOST "docker exec supabase-db pg_dump -U postgres -d postgres -t public.field_agent_leads -Fc" > field-agent-leads.dump
--
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-field-agent-leads.sql
--
-- REQUIRED afterwards: re-apply supabase/migrations/20261211090000_field_agent_listings.sql
-- (idempotent). It restores the phase 2 versions of admin_get_field_agent_settings()
-- and admin_update_field_agent_settings(), which this file removes. Deploy a frontend
-- without the Leads admin section first.

begin;

drop trigger if exists trg_customer_orders_field_agent_lead_closed on public.customer_orders;
drop trigger if exists trg_customer_orders_field_agent_lead on public.customer_orders;
drop trigger if exists trg_field_agent_leads_set_updated_at on public.field_agent_leads;

drop function if exists public.admin_update_field_agent_settings(jsonb);
drop function if exists public.admin_get_field_agent_settings();
drop function if exists public.admin_field_agent_lead_counts();
drop function if exists public.admin_update_field_agent_lead(uuid, text, text, uuid);
drop function if exists public.admin_create_field_agent_lead(uuid, text, text);
drop function if exists public.field_agent_lead_admin_row(uuid);
drop view if exists public.field_agent_lead_candidates_admin;
drop view if exists public.field_agent_leads_admin;

drop function if exists public.field_agent_lead_confirm(uuid, text);
drop function if exists public.field_agent_lead_send_code(uuid);
drop function if exists public.field_agent_lead_options_sent(uuid, text);
drop function if exists public.field_agent_claim_lead(uuid);
drop function if exists public.field_agent_my_leads();
drop function if exists public.field_agent_require_active();
drop function if exists public.field_agent_lead_on_order_closed();
drop function if exists public.field_agent_lead_from_paid_order();
drop function if exists public.field_agent_complete_lead(uuid, text);
drop function if exists public.field_agent_sweep_leads();
drop function if exists public.field_agent_reopen_lead(uuid, boolean);
drop function if exists public.field_agent_open_lead(uuid, text, text, text);
drop function if exists public.field_agent_notify_lead(uuid);
drop function if exists public.field_agent_lead_row(public.field_agent_leads, boolean);
drop function if exists public.field_agent_lead_offered(public.field_agent_leads, public.field_agents);
drop function if exists public.field_agent_lead_code_hash(uuid, text);

drop index if exists public.uq_field_agent_ledger_lead;
alter table public.field_agent_ledger drop column if exists lead_id;
drop table if exists public.field_agent_leads;

alter table public.field_agent_settings
  drop column if exists house_finding_fee_bdt,
  drop column if exists lead_claim_minutes,
  drop column if exists lead_response_hours;

-- Back to the phase 1 list of history kinds; lead history rows go with the leads.
delete from public.field_agent_events where kind = 'lead_expired';
alter table public.field_agent_events drop constraint if exists field_agent_events_kind_check;
alter table public.field_agent_events add constraint field_agent_events_kind_check check (kind in (
  'applied', 'reapplied', 'approved', 'rejected', 'suspended', 'reinstated', 'banned',
  'frozen', 'unfrozen', 'strike', 'suspension_expired'));

delete from public.sms_outbox where template in ('agent_new_lead', 'agent_lead_code', 'agent_lead_assigned') and status = 'pending';

commit;
