-- Rollback for supabase/migrations/20261208090000_order_stats_api.sql.
--
-- Drops the read-only order report functions. No data is touched: the migration
-- added no table, column, index or policy.
--
-- Remove the order-stats function and its nginx location as well, or the API
-- answers 500.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-order-stats-api.sql

begin;

drop function if exists public.agent_order_recent(int);
drop function if exists public.agent_order_stats_summary(text);
drop function if exists public.agent_order_stats_series(text, int, date, text);
drop function if exists public.os_zero();
drop function if exists public.os_order_facts();

notify pgrst, 'reload schema';

commit;
