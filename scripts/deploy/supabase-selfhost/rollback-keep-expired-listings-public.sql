-- Rollback for supabase/migrations/20261205090000_keep_expired_listings_public.sql:
-- the catalogue view hides expired listings again (definition from 20261118120000).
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
  and p.deleted_at is null
  and (p.expires_at is null or p.expires_at > now());

grant select on public.public_property_catalog to anon, authenticated, service_role;

commit;
