-- Revert of supabase/migrations/20261210090000_field_agents.sql.
-- Drops the field agent functions, the admin view, the four tables and the
-- agents.view / agents.manage permission rows.
--
-- WARNING: this deletes every field agent application, its history and its
-- working areas. KYC images in the id-documents bucket are not touched. Take a
-- dump first if any agent exists:
--   ssh root@HOST "docker exec supabase-db pg_dump -U postgres -d postgres \
--     -t public.field_agents -t public.field_agent_areas -t public.field_agent_events -Fc" > field-agents.dump
--
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-field-agents.sql
--
-- Deploy a frontend without the Agents admin section and the /agent portal first,
-- or both will show "not set up" errors. Afterwards put the role counts in
-- scripts/deploy/supabase-selfhost/rls-tests.sql (T0.2) and
-- tests/adminPermissions.test.mjs back to 19 / 10 / 8 / 7.
-- Roll back the later field agent migrations first (payouts, leads, listings, in that order).

begin;

drop function if exists public.admin_field_agent_counts();
drop function if exists public.admin_add_field_agent_strike(uuid, text);
drop function if exists public.admin_set_field_agent_freeze(uuid, boolean, text);
drop function if exists public.admin_set_field_agent_status(uuid, text, text, int, boolean);
drop function if exists public.admin_review_field_agent(uuid, boolean, text);
drop function if exists public.field_agent_admin_row(uuid);
drop view if exists public.field_agents_admin;

drop function if exists public.field_agent_apply(text, text, text, text, text, text, text, jsonb, text);
drop function if exists public.get_my_field_agent();
drop function if exists public.field_agent_release_expired_suspensions(uuid);
drop function if exists public.field_agent_own_row(uuid);
drop function if exists public.field_agent_verify_phone_otp(text);
drop function if exists public.field_agent_request_phone_otp(text);
drop function if exists public.field_agent_log_event(uuid, text, text, uuid, text, jsonb);
drop function if exists public.field_agent_try_phone(text);
drop function if exists public.field_agent_otp_hash(uuid, text);
drop function if exists public.field_agent_new_code();

drop table if exists public.field_agent_phone_otps;
drop table if exists public.field_agent_events;
drop table if exists public.field_agent_areas;
drop table if exists public.field_agents;

delete from public.admin_role_permissions where permission in ('agents.view', 'agents.manage', 'agents.payouts');

-- Unsent agent texts would be skipped as unknown templates once the frontend
-- templates are gone; remove them so the outbox stays clean.
delete from public.sms_outbox where template like 'agent\_%' and status = 'pending';

commit;
