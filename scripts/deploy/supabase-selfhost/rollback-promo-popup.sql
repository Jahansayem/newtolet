-- Rollback for supabase/migrations/20261206090000_promo_popup.sql:
-- admin_update_site_settings goes back to its 20261025090000 body (no promo_popup key) and the
-- site_settings.promo_popup column is dropped. Deploy a frontend that does not select
-- promo_popup first, or the admin settings screens will fail to load.
begin;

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
      when 'contact_info', 'featured_property_ids' then perform public.assert_admin_permission('content.manage');
      else raise exception using errcode = 'P0001', message = format('ADMIN_VALIDATION: Unknown setting %s.', v_key);
    end case;
  end loop;

  select * into v_row from public.site_settings order by created_at limit 1 for update;
  if not found then
    insert into public.site_settings default values returning * into v_row;
  end if;
  v_before := jsonb_build_object('maintenance_mode', v_row.maintenance_mode, 'auto_approve_properties', v_row.auto_approve_properties,
    'site_theme', v_row.site_theme, 'contact_info', v_row.contact_info, 'featured_property_ids', to_jsonb(v_row.featured_property_ids));

  update public.site_settings
  set maintenance_mode = coalesce((p_patch ->> 'maintenance_mode')::boolean, maintenance_mode),
      auto_approve_properties = coalesce((p_patch ->> 'auto_approve_properties')::boolean, auto_approve_properties),
      site_theme = case when p_patch ? 'site_theme' and (p_patch ->> 'site_theme') in ('light', 'dark') then p_patch ->> 'site_theme' else site_theme end,
      contact_info = case when p_patch ? 'contact_info' then coalesce(p_patch -> 'contact_info', '{}'::jsonb) else contact_info end,
      featured_property_ids = case when p_patch ? 'featured_property_ids'
        then coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(p_patch -> 'featured_property_ids') x), '{}'::uuid[])
        else featured_property_ids end,
      updated_at = now()
  where id = v_row.id returning * into v_row;

  v_audit_id := public.log_admin_action('settings.update', 'site_settings', v_row.id::text, null, v_before,
    jsonb_build_object('maintenance_mode', v_row.maintenance_mode, 'auto_approve_properties', v_row.auto_approve_properties,
      'site_theme', v_row.site_theme, 'contact_info', v_row.contact_info, 'featured_property_ids', to_jsonb(v_row.featured_property_ids)),
    jsonb_build_object('keys', (select jsonb_agg(k) from jsonb_object_keys(p_patch) k)));
  return jsonb_build_object('row', to_jsonb(v_row), 'audit_id', v_audit_id);
end;
$$;

alter table public.site_settings drop column if exists promo_popup;

commit;
