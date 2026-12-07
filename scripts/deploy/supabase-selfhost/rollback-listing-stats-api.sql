-- Rollback for supabase/migrations/20261207090000_listing_stats_api.sql.
--
-- Drops the read-only listing statistics functions. No data is touched: the
-- migration added no table, column, index or policy.
--
-- Remove the listing-stats function and its nginx location as well, or the API
-- answers 500.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-listing-stats-api.sql

begin;

drop function if exists public.agent_listing_recent(timestamptz, int);
drop function if exists public.agent_listing_stats_hourly(timestamptz, timestamptz, text);
drop function if exists public.agent_listing_stats_daily(date, date, text);
drop function if exists public.agent_listing_stats_summary(text);
drop function if exists public.ls_check_tz(text);
drop function if exists public.ls_listing_counts(timestamptz, timestamptz);
drop function if exists public.ls_listing_zero();
drop function if exists public.ls_listing_events(timestamptz, timestamptz);

notify pgrst, 'reload schema';

commit;
