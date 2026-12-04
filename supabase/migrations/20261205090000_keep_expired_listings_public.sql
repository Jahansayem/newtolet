-- Expired listings stay public.
--
-- expires_at (60 days after creation or renewal) used to hide a listing from search, the sitemap
-- and this view. All existing listings share one backfilled expiry date, so the whole catalogue
-- would have disappeared at once. Expiry is now only a freshness marker: the owner is asked to
-- renew and the listing page says it has not been renewed recently.
--
-- Recreates public.public_property_catalog (agent-listings API, listing SEO) exactly as in
-- 20261118120000_listing_availability_rent_includes.sql without the expiry condition.
-- REQUIRES 20261118120000 to be applied first (it adds availability_status / rent_includes).
-- The expires_at column, its default and the renew function are unchanged.
--
-- Roll back: scripts/deploy/supabase-selfhost/rollback-keep-expired-listings-public.sql

begin;

create or replace view public.public_property_catalog
with (security_invoker = true) as
select
  p.id,
  p.property_id_number,
  p.category,
  p.property_type,
  p.total_rooms,
  p.total_bathrooms,
  p.balcony,
  p.floor_level,
  p.occupancy,
  p.room_size_sqft,
  p.rent_amount_bdt,
  p.rent_period,
  p.state_district,
  p.area,
  p.sub_area,
  p.short_description,
  p.available_from,
  p.deadline,
  p.status,
  p.created_at,
  p.updated_at,
  p.reviewed_at,
  p.is_featured,
  p.is_active,
  p.is_pinned,
  p.pinned_at,
  p.pinned_until,
  p.total_kitchen,
  p.dining_rooms,
  p.living_rooms,
  p.is_rent_negotiable,
  p.lat,
  p.lng,
  p.expires_at,
  p.whatsapp_enabled,
  p.availability_status,
  p.rent_includes
from public.properties p
where p.status = 'approved'
  and coalesce(p.is_active, true) = true
  and p.deleted_at is null;

grant select on public.public_property_catalog to anon, authenticated, service_role;

commit;
