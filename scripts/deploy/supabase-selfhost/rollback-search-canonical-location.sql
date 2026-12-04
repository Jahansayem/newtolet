-- Rollback for supabase/migrations/20261204090000_search_canonical_location.sql.
-- The website falls back to matching on state_district when the columns are gone.
begin;
drop trigger if exists trg_properties_set_search_location on public.properties;
drop function if exists public.properties_set_search_location();
drop index if exists public.idx_properties_search_district;
drop index if exists public.idx_properties_search_division;
alter table public.properties drop column if exists search_district;
alter table public.properties drop column if exists search_division;
drop function if exists public.resolve_listing_location(text, text);
drop table if exists public.search_locations;
drop function if exists public.search_location_key(text);
notify pgrst, 'reload schema';
commit;
