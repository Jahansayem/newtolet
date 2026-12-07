-- Revert of supabase/migrations/20261213090000_field_agent_payouts.sql.
-- Drops the payout and referral functions, their triggers, the payouts table, the
-- ledger links, the referral / payout settings and the agents.payouts permission.
--
-- WARNING: this deletes every payout record, including TrxIDs of money already sent.
-- Ledger entries stay (with their paid_at), but lose the link to their payout and to
-- the earning a referral row came from. Earn Money balances already moved into the
-- agent ledger are NOT moved back. Take a dump first:
--   ssh root@HOST "docker exec supabase-db pg_dump -U postgres -d postgres \
--     -t public.field_agent_payouts -t public.field_agent_ledger -Fc" > field-agent-payouts.dump
--
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-field-agent-payouts.sql
--
-- REQUIRED afterwards: re-apply supabase/migrations/20261211090000_field_agent_listings.sql
-- and then 20261212090000_field_agent_leads.sql (both idempotent). They restore the
-- earlier versions of field_agent_balances(), field_agent_reverse_entry() and the two
-- settings functions, which this file leaves in their payout-aware form (they would
-- fail on the dropped columns). Put the role counts in rls-tests.sql (T0.2) and
-- tests/adminPermissions.test.mjs back to 21 / 12 / 9 / 8. Deploy a frontend without
-- the Agent payouts admin section first.

begin;

drop trigger if exists trg_field_agents_on_approved on public.field_agents;
drop trigger if exists trg_field_agent_ledger_referrals on public.field_agent_ledger;
drop trigger if exists trg_field_agent_payouts_set_updated_at on public.field_agent_payouts;

drop function if exists public.admin_field_agent_payout_counts();
drop function if exists public.admin_run_field_agent_weekly_batch(boolean);
drop function if exists public.admin_review_field_agent_payout(uuid, text, text, text);
drop function if exists public.field_agent_payout_admin_row(uuid);
drop view if exists public.field_agent_payouts_admin;

drop function if exists public.field_agent_my_referrals();
drop function if exists public.field_agent_my_payouts();
drop function if exists public.field_agent_request_payout();
drop function if exists public.field_agent_open_payout(uuid, text);
drop function if exists public.field_agent_on_approved();
drop function if exists public.field_agent_carry_legacy_balance(uuid);
drop function if exists public.field_agent_pay_referrals();
-- Replaced, not dropped for good: the two re-applied migrations create them again.
drop function if exists public.field_agent_reverse_entry(bigint, text);
drop function if exists public.field_agent_balances(uuid);
drop function if exists public.admin_update_field_agent_settings(jsonb);
drop function if exists public.admin_get_field_agent_settings();

drop index if exists public.uq_field_agent_ledger_opening;
drop index if exists public.uq_field_agent_ledger_referral_bonus;
drop index if exists public.uq_field_agent_ledger_referral;
drop index if exists public.idx_field_agent_ledger_source;
drop index if exists public.idx_field_agent_ledger_payout;
alter table public.field_agent_ledger
  drop column if exists payout_id,
  drop column if exists source_entry_id,
  drop column if exists source_agent_id;

drop table if exists public.field_agent_payouts;

alter table public.field_agent_settings
  drop column if exists referral_bonus_bdt,
  drop column if exists referral_l1_percent,
  drop column if exists referral_l2_percent,
  drop column if exists referral_months,
  drop column if exists min_payout_bdt,
  drop column if exists last_weekly_batch;

delete from public.admin_role_permissions where permission = 'agents.payouts';
delete from public.sms_outbox where template = 'agent_payout_paid' and status = 'pending';

commit;
