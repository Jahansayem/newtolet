-- Promo popup: an admin-managed image dialog shown to visitors when they open the site.
--
-- The whole popup is one jsonb value on the single public.site_settings row, so it needs no new
-- table, permission or anon-callable function:
--   { enabled, title, image_url, image_path, cta_label, cta_url, frequency, version }
-- Visitors read it through the existing "Anyone can read site settings" SELECT policy. Admins
-- write it only through admin_update_site_settings (content.manage, audited), which is recreated
-- here with a 'promo_popup' key. The function validates the value, keeps only the known keys and
-- stamps `version` itself; the site uses a new version to show the popup again to visitors who
-- dismissed the previous one.
--
-- REQUIRES 20261025090000_admin_roles_audit_rpcs.sql. Re-running that file restores the older
-- admin_update_site_settings body (without promo_popup): re-apply this file afterwards.
--
-- Apply BEFORE deploying the frontend that selects site_settings.promo_popup:
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < supabase/migrations/20261206090000_promo_popup.sql
--
-- Roll back: scripts/deploy/supabase-selfhost/rollback-promo-popup.sql

begin;

alter table public.site_settings add column if not exists promo_popup jsonb not null default '{}'::jsonb;

create or replace function public.admin_update_site_settings(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_row public.site_settings%rowtype;
  v_before jsonb;
  v_audit_id bigint;
  v_key text;
  v_in jsonb;
  v_promo jsonb;
  v_title text;
  v_image_url text;
  v_image_path text;
  v_cta_label text;
  v_cta_url text;
  v_frequency text;
  v_enabled boolean;
begin
  if v_actor is null then
    raise exception using errcode = 'P0001', message = 'ADMIN_PERMISSION_DENIED: Authentication required.';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Nothing to update.';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    case v_key
      when 'maintenance_mode', 'auto_approve_properties', 'site_theme' then perform public.assert_admin_permission('settings.manage');
      when 'contact_info', 'featured_property_ids', 'promo_popup' then perform public.assert_admin_permission('content.manage');
      else raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: Unknown setting %s.', v_key);
    end case;
  end loop;

  if p_patch ? 'promo_popup' then
    v_in := p_patch -> 'promo_popup';
    if v_in is null or jsonb_typeof(v_in) <> 'object' then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The promo popup must be an object.';
    end if;
    if v_in ? 'enabled' and jsonb_typeof(v_in -> 'enabled') <> 'boolean' then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The promo popup "enabled" value must be true or false.';
    end if;
    v_enabled := coalesce((v_in ->> 'enabled')::boolean, false);
    v_title := btrim(coalesce(v_in ->> 'title', ''));
    v_image_url := btrim(coalesce(v_in ->> 'image_url', ''));
    v_image_path := btrim(coalesce(v_in ->> 'image_path', ''));
    v_cta_label := btrim(coalesce(v_in ->> 'cta_label', ''));
    v_cta_url := btrim(coalesce(v_in ->> 'cta_url', ''));
    v_frequency := coalesce(nullif(btrim(coalesce(v_in ->> 'frequency', '')), ''), 'session');

    if char_length(v_title) > 120 then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The popup title can be at most 120 characters.';
    end if;
    if char_length(v_cta_label) > 40 then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The button text can be at most 40 characters.';
    end if;
    if v_frequency not in ('session', 'daily', 'always') then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Unknown popup frequency.';
    end if;
    if v_image_url <> '' and (v_image_url !~ '^https://[^[:space:]\\]+$' or char_length(v_image_url) > 1000) then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The popup image must be an https:// address.';
    end if;
    if v_image_path <> '' and (v_image_path !~ '^promo/[A-Za-z0-9._-]+$' or char_length(v_image_path) > 200) then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Unknown popup image path.';
    end if;
    -- A link is either a page on this site ("/orderhome", never "//host") or an https:// address.
    if v_cta_url <> '' and (
      char_length(v_cta_url) > 500
      or v_cta_url ~ '[[:space:]\\]'
      or not (v_cta_url ~ '^/([^/]|$)' or v_cta_url ~ '^https://[^/]')
    ) then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: The button link must start with / or https://.';
    end if;
    if v_enabled and v_image_url = '' then
      raise exception using errcode = 'P0001', message = 'ADMIN_VALIDATION: Add an image before turning the popup on.';
    end if;

    v_promo := jsonb_build_object(
      'enabled', v_enabled,
      'title', v_title,
      'image_url', v_image_url,
      'image_path', v_image_path,
      'cta_label', v_cta_label,
      'cta_url', v_cta_url,
      'frequency', v_frequency,
      'version', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  end if;

  select * into v_row from public.site_settings order by created_at limit 1 for update;
  if not found then
    insert into public.site_settings default values returning * into v_row;
  end if;
  v_before := jsonb_build_object('maintenance_mode', v_row.maintenance_mode, 'auto_approve_properties', v_row.auto_approve_properties,
    'site_theme', v_row.site_theme, 'contact_info', v_row.contact_info, 'featured_property_ids', to_jsonb(v_row.featured_property_ids),
    'promo_popup', v_row.promo_popup);

  update public.site_settings
  set maintenance_mode = coalesce((p_patch ->> 'maintenance_mode')::boolean, maintenance_mode),
      auto_approve_properties = coalesce((p_patch ->> 'auto_approve_properties')::boolean, auto_approve_properties),
      site_theme = case when p_patch ? 'site_theme' and (p_patch ->> 'site_theme') in ('light', 'dark') then p_patch ->> 'site_theme' else site_theme end,
      contact_info = case when p_patch ? 'contact_info' then coalesce(p_patch -> 'contact_info', '{}'::jsonb) else contact_info end,
      featured_property_ids = case when p_patch ? 'featured_property_ids'
        then coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(p_patch -> 'featured_property_ids') x), '{}'::uuid[])
        else featured_property_ids end,
      promo_popup = case when p_patch ? 'promo_popup' then v_promo else promo_popup end,
      updated_at = now()
  where id = v_row.id returning * into v_row;

  v_audit_id := public.log_admin_action('settings.update', 'site_settings', v_row.id::text, null, v_before,
    jsonb_build_object('maintenance_mode', v_row.maintenance_mode, 'auto_approve_properties', v_row.auto_approve_properties,
      'site_theme', v_row.site_theme, 'contact_info', v_row.contact_info, 'featured_property_ids', to_jsonb(v_row.featured_property_ids),
      'promo_popup', v_row.promo_popup),
    jsonb_build_object('keys', (select jsonb_agg(k) from jsonb_object_keys(p_patch) k)));
  return jsonb_build_object('row', to_jsonb(v_row), 'audit_id', v_audit_id);
end;
$$;

revoke all on function public.admin_update_site_settings(jsonb) from public, anon;
grant execute on function public.admin_update_site_settings(jsonb) to authenticated;

-- PostgREST must learn the new column before the site can select it.
notify pgrst, 'reload schema';

commit;
