-- Revert of supabase/migrations/20261211090000_field_agent_listings.sql.
-- Drops the agent listing and ledger functions, the three triggers, the review
-- view, the ledger and settings tables and the properties.field_agent_id column.
-- The phase 1 objects (20261210090000_field_agents.sql) are left alone.
--
-- WARNING: this deletes every agent earning and forgets which agent submitted
-- which listing (the listings themselves stay). Take a dump first if the ledger
-- has rows:
--   ssh root@HOST "docker exec supabase-db pg_dump -U postgres -d postgres \
--     -t public.field_agent_ledger -t public.field_agent_settings -Fc" > field-agent-ledger.dump
--   ssh root@HOST "docker exec supabase-db psql -U postgres -d postgres -Atc \
--     \"copy (select id, field_agent_id from public.properties where field_agent_id is not null) to stdout csv\"" > agent-listings.csv
--
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-field-agent-listings.sql
--
-- Deploy a frontend without the Agent listings admin section first, or it will
-- show a "not set up" notice.

begin;

drop trigger if exists trg_unlock_refund_field_agent_reverse on public.contact_unlock_refund_requests;
drop trigger if exists trg_contact_views_field_agent_commission on public.contact_views;
drop trigger if exists trg_properties_stamp_field_agent on public.properties;

drop function if exists public.admin_update_field_agent_settings(numeric, int);
drop function if exists public.admin_get_field_agent_settings();
drop function if exists public.admin_field_agent_wallet(uuid);
drop function if exists public.admin_mark_field_agent_listing_fake(uuid, text);
drop view if exists public.field_agent_listings_admin;

drop function if exists public.field_agent_my_wallet();
drop function if exists public.field_agent_my_listings();
drop function if exists public.field_agent_require_self();
drop function if exists public.field_agent_reverse_refunded_unlock();
drop function if exists public.field_agent_credit_unlock();
drop function if exists public.field_agent_reverse_entry(bigint, text);
drop function if exists public.field_agent_balances(uuid);
drop function if exists public.properties_stamp_field_agent();
drop function if exists public.field_agent_active_id();

drop table if exists public.field_agent_ledger;
drop table if exists public.field_agent_settings;

drop index if exists public.idx_properties_field_agent;
alter table public.properties drop column if exists field_agent_id;

commit;
