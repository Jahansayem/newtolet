-- Admin RLS / permission assertion suite. Run by run-rls-tests.sh inside
-- BEGIN ... ROLLBACK (the runner adds both), as `postgres`.
--
-- Conventions: every check is a DO block that RAISEs 'TEST FAIL: ...' on the
-- wrong outcome (psql stops on the first failure); a passing block is followed
-- by `select 'PASS ...'`. The final line prints RLS_TESTS_PASSED.

-- ---------------------------------------------------------------------------
-- Fixtures (rolled back with the transaction)
-- ---------------------------------------------------------------------------
create temp table t_ids (k text primary key, id uuid not null);
insert into t_ids values
  ('super',  '00000000-0000-4000-8000-000000000001'),
  ('mod',    '00000000-0000-4000-8000-000000000002'),
  ('fin',    '00000000-0000-4000-8000-000000000003'),
  ('plain',  '00000000-0000-4000-8000-000000000004'),
  ('legacy', '00000000-0000-4000-8000-000000000005'),
  ('pay',    '00000000-0000-4000-8000-0000000000a1'),
  ('prop',   '00000000-0000-4000-8000-0000000000b1'),
  ('fb',     '00000000-0000-4000-8000-0000000000c1');
grant select on t_ids to public;

insert into public.users (id, email, name, is_admin, is_active, credits, role) values
  ((select id from t_ids where k = 'super'),  'rls-super@test.local',  'RLS Super',  true,  true, 0,  'tenant'),
  ((select id from t_ids where k = 'mod'),    'rls-mod@test.local',    'RLS Mod',    false, true, 0,  'tenant'),
  ((select id from t_ids where k = 'fin'),    'rls-fin@test.local',    'RLS Fin',    false, true, 0,  'tenant'),
  ((select id from t_ids where k = 'plain'),  'rls-plain@test.local',  'RLS Plain',  false, true, 20, 'tenant'),
  ((select id from t_ids where k = 'legacy'), 'rls-legacy@test.local', 'RLS Legacy', true,  true, 0,  'tenant');

insert into public.admin_memberships (user_id, role, source) values
  ((select id from t_ids where k = 'super'), 'super_admin', 'manual'),
  ((select id from t_ids where k = 'mod'),   'moderator',   'manual'),
  ((select id from t_ids where k = 'fin'),   'finance',     'manual');

insert into public.payment_transactions (id, user_id, transaction_id, amount, status, credits_to_add, provider)
values ((select id from t_ids where k = 'pay'), (select id from t_ids where k = 'plain'), 'RLS-TEST-TXN-1', 500, 'awaiting_admin_approval', 50, 'eps');

insert into public.properties (id, user_id, category, property_type, rent_period, state_district, area, contact_number, rent_amount_bdt, short_description, status)
values ((select id from t_ids where k = 'prop'), (select id from t_ids where k = 'plain'), 'Flat', 'Family', 'monthly', 'Dhaka', 'Mirpur', '01711111111', 12000, 'RLS test listing', 'pending');

insert into public.feedback (id, user_id, name, feedback, status)
values ((select id from t_ids where k = 'fb'), (select id from t_ids where k = 'plain'), 'RLS Plain', 'pending feedback should be hidden', 'pending');

-- ---------------------------------------------------------------------------
-- T0. structure
-- ---------------------------------------------------------------------------
do $$
declare v text;
begin
  select string_agg(c.relname, ', ') into v from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  if v is not null then raise exception 'TEST FAIL: tables without RLS: %', v; end if;
end $$;
select 'PASS T0.1 every public table has RLS';

do $$
declare c int;
begin
  select count(*) into c from public.admin_role_permissions where role = 'super_admin';
  if c <> 22 then raise exception 'TEST FAIL: super_admin has % permissions, expected 22', c; end if;
  select count(*) into c from public.admin_role_permissions where role = 'moderator';
  if c <> 12 then raise exception 'TEST FAIL: moderator has % permissions, expected 12', c; end if;
  select count(*) into c from public.admin_role_permissions where role = 'finance';
  if c <> 10 then raise exception 'TEST FAIL: finance has % permissions, expected 10', c; end if;
  select count(*) into c from public.admin_role_permissions where role = 'support';
  if c <> 8 then raise exception 'TEST FAIL: support has % permissions, expected 8', c; end if;
  select count(*) into c from public.admin_role_permissions where role = 'content_manager';
  if c <> 5 then raise exception 'TEST FAIL: content_manager has % permissions, expected 5', c; end if;
end $$;
select 'PASS T0.2 permission matrix counts match src/lib/adminPermissions.js';

do $$
declare c int;
begin
  select count(*) into c from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute');
  if c > 7 + (to_regproc('public.track_customer_event') is not null)::int then raise exception 'TEST FAIL: % SECURITY DEFINER functions are executable by anon (allow-list is 7, +1 with track_customer_event)', c; end if;
  if has_function_privilege('anon', 'public.increment_user_credits(uuid,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.increment_user_credits(uuid,integer)', 'execute') then
    raise exception 'TEST FAIL: increment_user_credits is still client-executable';
  end if;
  if has_function_privilege('anon', 'public.approve_credit_payment_transaction(uuid,uuid)', 'execute') then
    raise exception 'TEST FAIL: approve_credit_payment_transaction is executable by anon';
  end if;
  if has_function_privilege('authenticated', 'public.log_admin_action(text,text,text,text,jsonb,jsonb,jsonb)', 'execute') then
    raise exception 'TEST FAIL: log_admin_action is client-executable';
  end if;
end $$;
select 'PASS T0.3 function execute sweep';

-- ---------------------------------------------------------------------------
-- T1. anon
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);

do $$
begin
  perform count(*) from public.admin_audit_log;
  raise exception 'TEST FAIL: anon can read admin_audit_log';
exception when insufficient_privilege then null;
end $$;
select 'PASS T1.1 anon cannot read the audit log';

do $$
begin
  perform public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], 'approved');
  raise exception 'TEST FAIL: anon could execute admin_set_property_status';
exception when insufficient_privilege then null;
end $$;
select 'PASS T1.2 anon cannot execute admin RPCs';

do $$
begin
  perform * from public.approve_credit_payment_transaction((select id from t_ids where k = 'pay'), (select id from t_ids where k = 'super'));
  raise exception 'TEST FAIL: anon could execute approve_credit_payment_transaction';
exception when insufficient_privilege then null;
end $$;
select 'PASS T1.3 anon cannot approve payments';

do $$
declare c int;
begin
  select count(*) into c from public.feedback where status = 'pending';
  if c <> 0 then raise exception 'TEST FAIL: anon sees % pending feedback rows', c; end if;
end $$;
select 'PASS T1.4 anon only sees approved public feedback';

do $$
begin
  if public.is_current_user_admin() then raise exception 'TEST FAIL: anon is admin'; end if;
end $$;
select 'PASS T1.5 is_current_user_admin() is false for anon';

reset role;

-- ---------------------------------------------------------------------------
-- T2. plain authenticated user
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);

do $$
begin
  update public.users set name = 'RLS Plain Renamed' where id = auth.uid();
  if not found then raise exception 'TEST FAIL: plain user could not update own name'; end if;
end $$;
select 'PASS T2.1 plain user can edit own profile fields';

do $$
begin
  update public.users set is_admin = true where id = auth.uid();
  raise exception 'TEST FAIL: plain user promoted themselves to admin';
exception when others then
  if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on is_admin self-update: %', sqlerrm; end if;
end $$;
select 'PASS T2.2 plain user cannot set own is_admin';

do $$
begin
  update public.users set credits = 999999 where id = auth.uid();
  raise exception 'TEST FAIL: plain user changed own credits';
exception when others then
  if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on credits self-update: %', sqlerrm; end if;
end $$;
select 'PASS T2.3 plain user cannot set own credits';

do $$
declare p jsonb := public.get_my_admin_profile();
begin
  if jsonb_array_length(p -> 'roles') <> 0 or (p ->> 'legacy_admin')::boolean then
    raise exception 'TEST FAIL: plain profile has roles: %', p;
  end if;
end $$;
select 'PASS T2.4 plain user has no admin roles';

do $$
begin
  perform public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], 'approved');
  raise exception 'TEST FAIL: plain user approved a listing';
exception when others then
  if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T2.5 plain user is denied by admin RPCs';

do $$
declare c int;
begin
  select count(*) into c from public.admin_audit_log;
  if c <> 0 then raise exception 'TEST FAIL: plain user sees % audit rows', c; end if;
  select count(*) into c from public.customer_search_history where user_id is distinct from auth.uid();
  if c <> 0 then raise exception 'TEST FAIL: plain user sees other users'' search history'; end if;
end $$;
select 'PASS T2.6 plain user sees no audit rows and no foreign search history';

reset role;

-- ---------------------------------------------------------------------------
-- T3. moderator
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'mod'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'mod'), true);

do $$
begin
  if not public.is_current_user_admin() then raise exception 'TEST FAIL: moderator is not recognised as staff'; end if;
  if not public.admin_has_permission('properties.moderate') then raise exception 'TEST FAIL: moderator lacks properties.moderate'; end if;
  if public.admin_has_permission('payments.review') then raise exception 'TEST FAIL: moderator has payments.review'; end if;
end $$;
select 'PASS T3.1 moderator permissions';

do $$
begin
  perform public.admin_review_payment((select id from t_ids where k = 'pay'), 'approve');
  raise exception 'TEST FAIL: moderator approved a payment';
exception when others then
  if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T3.2 moderator cannot approve payments';

do $$
declare r jsonb; c int;
begin
  r := public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], 'approved', null, 'looks fine');
  if (r ->> 'count')::int <> 1 then raise exception 'TEST FAIL: approve returned %', r; end if;
  if (select status from public.properties where id = (select id from t_ids where k = 'prop')) <> 'approved' then
    raise exception 'TEST FAIL: property not approved';
  end if;
  if (select reviewed_by from public.properties where id = (select id from t_ids where k = 'prop')) <> auth.uid() then
    raise exception 'TEST FAIL: reviewed_by is not the actor';
  end if;
  select count(*) into c from public.admin_audit_log;
  if c <> 0 then raise exception 'TEST FAIL: moderator can read the audit log'; end if;
end $$;
select 'PASS T3.3 moderator approves a listing (audit written, not readable by moderator)';

do $$
begin
  perform public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], 'rejected');
  raise exception 'TEST FAIL: rejection without a reason was accepted';
exception when others then
  if sqlerrm not like 'ADMIN_VALIDATION%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T3.4 rejecting a listing requires a reason';

reset role;

do $$
declare c int;
begin
  select count(*) into c from public.admin_audit_log where action = 'property.set_status' and entity_id = (select id::text from t_ids where k = 'prop');
  if c <> 1 then raise exception 'TEST FAIL: expected 1 property audit row, found %', c; end if;
end $$;
select 'PASS T3.5 exactly one audit row for the approval';

-- ---------------------------------------------------------------------------
-- T4. finance
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);

do $$
declare r jsonb; bal int;
begin
  r := public.admin_approve_payment((select id from t_ids where k = 'pay'));
  if (r -> 'row' ->> 'status') <> 'credited' then raise exception 'TEST FAIL: approve result %', r; end if;
  select credits into bal from public.users where id = (select id from t_ids where k = 'plain');
  if bal <> 70 then raise exception 'TEST FAIL: balance after approval is %, expected 70', bal; end if;
  if not exists (select 1 from public.credit_transactions where reference_id = (select id from t_ids where k = 'pay') and transaction_type = 'credit_purchase') then
    raise exception 'TEST FAIL: no ledger row for the approval';
  end if;
  if (r ->> 'audit_id') is null then raise exception 'TEST FAIL: approve returned no audit id'; end if;
  -- idempotent
  r := public.admin_approve_payment((select id from t_ids where k = 'pay'));
  select credits into bal from public.users where id = (select id from t_ids where k = 'plain');
  if bal <> 70 then raise exception 'TEST FAIL: second approval changed the balance to %', bal; end if;
end $$;
select 'PASS T4.1 finance approves a payment once (ledger + audit, idempotent)';

do $$
begin
  perform public.admin_review_payment((select id from t_ids where k = 'pay'), 'reject', 'duplicate');
  raise exception 'TEST FAIL: credited payment was rejected';
exception when others then
  if sqlerrm not like 'ADMIN_INVALID_TRANSITION%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T4.2 credited -> failed is an invalid transition';

do $$
begin
  perform public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], 'pending');
  raise exception 'TEST FAIL: finance changed a listing status';
exception when others then
  if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T4.3 finance cannot moderate listings';

do $$
begin
  perform public.admin_adjust_user_credits((select id from t_ids where k = 'plain'), -1000, 'test overdraft');
  raise exception 'TEST FAIL: overdraft adjustment accepted';
exception when others then
  if sqlerrm not like 'ADMIN_INSUFFICIENT_CREDITS%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T4.4 credit adjustment cannot go negative';

do $$
declare r jsonb; bal int;
begin
  r := public.admin_adjust_user_credits((select id from t_ids where k = 'plain'), 10, 'goodwill bonus', 70);
  select credits into bal from public.users where id = (select id from t_ids where k = 'plain');
  if bal <> 80 then raise exception 'TEST FAIL: balance after adjustment is %, expected 80', bal; end if;
  if not exists (select 1 from public.credit_transactions where transaction_type = 'admin_adjustment' and user_id = (select id from t_ids where k = 'plain')) then
    raise exception 'TEST FAIL: no admin_adjustment ledger row';
  end if;
end $$;
select 'PASS T4.5 credit adjustment writes the ledger';

do $$
begin
  perform public.admin_adjust_user_credits((select id from t_ids where k = 'plain'), 1, 'stale', 70);
  raise exception 'TEST FAIL: stale expected balance accepted';
exception when others then
  if sqlerrm not like 'ADMIN_CONFLICT%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T4.6 stale expected balance is rejected';

do $$
declare r jsonb; v int;
begin
  r := public.admin_update_pricing('{"contact_view": 12}'::jsonb, null, 'rls test');
  select contact_view into v from public.credit_settings where id = true;
  if v <> 12 then raise exception 'TEST FAIL: contact_view is %, expected 12', v; end if;
  if (select count(*) from public.credit_pricing_versions) < 2 then raise exception 'TEST FAIL: expected initial + new pricing versions'; end if;
  r := public.admin_rollback_pricing((select min(id) from public.credit_pricing_versions));
  select contact_view into v from public.credit_settings where id = true;
  if v = 12 then raise exception 'TEST FAIL: rollback did not restore contact_view'; end if;
end $$;
select 'PASS T4.7 pricing publish creates versions and rollback restores';

reset role;

-- ---------------------------------------------------------------------------
-- T5. super admin
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'super'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'super'), true);

do $$
declare c int; p jsonb := public.get_my_admin_profile();
begin
  select count(*) into c from public.admin_audit_log;
  if c < 3 then raise exception 'TEST FAIL: super admin sees % audit rows, expected >= 3', c; end if;
  if not (p -> 'permissions') ? 'audit.view' then raise exception 'TEST FAIL: super profile lacks audit.view: %', p; end if;
  if not (p -> 'capabilities') ? 'admin_review_payment' then raise exception 'TEST FAIL: capabilities missing: %', p -> 'capabilities'; end if;
end $$;
select 'PASS T5.1 super admin reads the audit log and profile';

do $$
declare r jsonb;
begin
  r := public.admin_set_user_roles((select id from t_ids where k = 'mod'), array['moderator', 'support']);
  if (r ->> 'count')::int <> 2 then raise exception 'TEST FAIL: set_user_roles returned %', r; end if;
  if not (select is_admin from public.users where id = (select id from t_ids where k = 'mod')) then
    raise exception 'TEST FAIL: is_admin mirror not set';
  end if;
  r := public.admin_set_user_roles((select id from t_ids where k = 'mod'), '{}');
  if (select is_admin from public.users where id = (select id from t_ids where k = 'mod')) then
    raise exception 'TEST FAIL: is_admin mirror not cleared';
  end if;
end $$;
select 'PASS T5.2 role assignment mirrors users.is_admin';

do $$
declare supers int;
begin
  select count(*) into supers from public.admin_memberships where role = 'super_admin' and is_active;
  if supers = 1 then
    begin
      perform public.admin_set_user_roles(auth.uid(), '{}');
      raise exception 'TEST FAIL: last super admin removed';
    exception when others then
      if sqlerrm not like 'ADMIN_CONFLICT%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
    end;
  end if;
end $$;
select 'PASS T5.3 last super admin guard (skipped when other super admins exist)';

do $$
declare r jsonb;
begin
  r := public.admin_blacklist_user((select id from t_ids where k = 'plain'), 'spam listings', 'rls test');
  if (r -> 'row' ->> 'blacklisted_by')::uuid <> auth.uid() then raise exception 'TEST FAIL: blacklisted_by is not the actor: %', r; end if;
  if (select is_active from public.users where id = (select id from t_ids where k = 'plain')) then raise exception 'TEST FAIL: user still active'; end if;
  begin
    perform public.admin_blacklist_user((select id from t_ids where k = 'plain'), 'again');
    raise exception 'TEST FAIL: duplicate blacklist accepted';
  exception when others then
    if sqlerrm not like 'ADMIN_CONFLICT%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
  end;
  r := public.admin_unblacklist_user((select id from t_ids where k = 'plain'), 'resolved');
  if (r -> 'row' ->> 'lifted_at') is null then raise exception 'TEST FAIL: lifted_at not set'; end if;
  if not (select is_active from public.users where id = (select id from t_ids where k = 'plain')) then raise exception 'TEST FAIL: user not reactivated'; end if;
  if (select count(*) from public.user_blacklist where user_id = (select id from t_ids where k = 'plain')) <> 1 then
    raise exception 'TEST FAIL: blacklist history was deleted';
  end if;
end $$;
select 'PASS T5.4 blacklist records the actor and keeps history';

do $$
declare r jsonb;
begin
  r := public.admin_review_feedback((select id from t_ids where k = 'fb'), 'approved', null, null, true);
  if (r -> 'row' ->> 'status') <> 'approved' or not (r -> 'row' ->> 'is_public')::boolean then raise exception 'TEST FAIL: feedback review %', r; end if;
  r := public.admin_update_site_settings('{"maintenance_mode": true}'::jsonb);
  if not (r -> 'row' ->> 'maintenance_mode')::boolean then raise exception 'TEST FAIL: maintenance_mode not set'; end if;
  r := public.admin_update_site_settings('{"maintenance_mode": false}'::jsonb);
end $$;
select 'PASS T5.5 feedback review and site settings';

reset role;

-- ---------------------------------------------------------------------------
-- T6. legacy admin (is_admin, no membership)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'legacy'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'legacy'), true);

do $$
declare p jsonb := public.get_my_admin_profile();
begin
  if not public.is_current_user_admin() then raise exception 'TEST FAIL: legacy admin not recognised'; end if;
  if not public.admin_has_permission('audit.view') then raise exception 'TEST FAIL: legacy admin lacks full access'; end if;
  if not (p ->> 'legacy_admin')::boolean then raise exception 'TEST FAIL: profile does not flag legacy admin: %', p; end if;
end $$;
select 'PASS T6.1 legacy is_admin user keeps full access until roles are assigned';

reset role;

-- ---------------------------------------------------------------------------
-- T7. audit immutability (even for the owner)
-- ---------------------------------------------------------------------------
do $$
begin
  update public.admin_audit_log set reason = 'tampered' where id = (select max(id) from public.admin_audit_log);
  raise exception 'TEST FAIL: audit row was updated';
exception when others then
  if sqlerrm not like 'ADMIN_CONFLICT%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
do $$
begin
  delete from public.admin_audit_log where id = (select max(id) from public.admin_audit_log);
  raise exception 'TEST FAIL: audit row was deleted';
exception when others then
  if sqlerrm not like 'ADMIN_CONFLICT%' then raise exception 'TEST FAIL: unexpected error: %', sqlerrm; end if;
end $$;
select 'PASS T7.1 audit log is append-only';

-- ---------------------------------------------------------------------------
-- T8. service role path for the Edge Function
-- ---------------------------------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
begin
  -- already credited: must return without error (idempotent) and without auth.uid()
  perform * from public.approve_credit_payment_transaction((select id from t_ids where k = 'pay'), (select id from t_ids where k = 'super'));
end $$;
select 'PASS T8.1 service role can call approve_credit_payment_transaction without a session';
reset role;

-- ---------------------------------------------------------------------------
-- T9. lock-down follow-up (20261101090000): skipped with a notice until that
--     migration is applied or streamed with --dry-run-lockdown.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then
    raise notice 'SKIP T9 lock-down checks: 20261101090000_lock_admin_direct_writes.sql not applied';
  end if;
end $$;

-- T6 stripped the moderator's roles; give them back as super_admin before the checks.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'super'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'super'), true);
do $$
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then return; end if;
  perform public.admin_set_user_roles((select id from t_ids where k = 'mod'), array['moderator']);
end $$;

-- T9.1 moderator cannot moderate a listing with a direct UPDATE (must use the RPC)
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'mod'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'mod'), true);
do $$
declare n int; cur text; trg int;
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then return; end if;
  select status into cur from public.properties where id = (select id from t_ids where k = 'prop');
  select count(*) into trg from pg_trigger where tgrelid = 'public.properties'::regclass and tgname = 'trg_properties_prevent_direct_moderation' and not tgisinternal;
  begin
    -- flip to whichever status differs from the current one so the trigger sees a real change
    update public.properties set status = case when status = 'rejected' then 'approved' else 'rejected' end
      where id = (select id from t_ids where k = 'prop');
    get diagnostics n = row_count;
    raise exception 'TEST FAIL: moderator changed a listing status with a direct update (rows=%, old status=%, admin=%, trigger=%)',
      n, cur, public.is_current_user_admin(), trg;
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on direct status update: %', sqlerrm; end if;
  end;
  begin
    update public.properties set is_featured = true where id = (select id from t_ids where k = 'prop');
    raise exception 'TEST FAIL: moderator set is_featured with a direct update';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on direct featured update: %', sqlerrm; end if;
  end;
end $$;
select case when to_regproc('public.prevent_direct_property_moderation_changes') is null then 'SKIP T9.1' else 'PASS T9.1 moderator cannot moderate listings with direct updates' end;

-- T9.2 the RPC path still works for the same moderator
do $$
declare r jsonb; cur text; tgt text;
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then return; end if;
  select status into cur from public.properties where id = (select id from t_ids where k = 'prop');
  tgt := case when cur = 'rejected' then 'approved' else 'rejected' end;
  r := public.admin_set_property_status(array[(select id from t_ids where k = 'prop')], tgt, 'duplicate listing', null, null);
  if (r->>'count')::int <> 1 then raise exception 'TEST FAIL: RPC rejected % rows, expected 1', r->>'count'; end if;
end $$;
select case when to_regproc('public.prevent_direct_property_moderation_changes') is null then 'SKIP T9.2' else 'PASS T9.2 moderator still moderates through admin_set_property_status' end;

-- T9.3 super_admin direct writes on payments / users hit no rows; blacklist insert is refused
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'super'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'super'), true);
do $$
declare n int;
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then return; end if;
  update public.payment_transactions set review_note = 'direct' where id = (select id from t_ids where k = 'pay');
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'TEST FAIL: super_admin updated a payment row directly (% rows)', n; end if;
  update public.users set name = 'direct rename' where id = (select id from t_ids where k = 'plain');
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'TEST FAIL: super_admin updated another user''s row directly (% rows)', n; end if;
  begin
    insert into public.user_blacklist (user_id, reason, blacklisted_by) values ((select id from t_ids where k = 'plain'), 'direct', auth.uid());
    raise exception 'TEST FAIL: super_admin inserted a blacklist row directly';
  exception when others then
    if sqlerrm like 'TEST FAIL%' then raise; end if;
    if sqlerrm not like '%row-level security%' then raise exception 'TEST FAIL: unexpected error on direct blacklist insert: %', sqlerrm; end if;
  end;
end $$;
select case when to_regproc('public.prevent_direct_property_moderation_changes') is null then 'SKIP T9.3' else 'PASS T9.3 super_admin direct writes on payments, users and blacklist are refused' end;

-- T9.4 owner may still resubmit (status back to pending) but nothing else
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
begin
  if to_regproc('public.prevent_direct_property_moderation_changes') is null then return; end if;
  update public.properties set status = 'pending', reviewed_at = null where id = (select id from t_ids where k = 'prop');
  if not found then raise exception 'TEST FAIL: owner could not resubmit their listing'; end if;
  begin
    update public.properties set status = 'approved' where id = (select id from t_ids where k = 'prop');
    raise exception 'TEST FAIL: owner approved their own listing';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on owner self-approval: %', sqlerrm; end if;
  end;
end $$;
select case when to_regproc('public.prevent_direct_property_moderation_changes') is null then 'SKIP T9.4' else 'PASS T9.4 owner can resubmit but not approve their own listing' end;
reset role;

-- ---------------------------------------------------------------------------
-- T10. customer events (20261102090000): skipped with a notice until that
--      migration is applied or streamed with --dry-run-customers.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regproc('public.track_customer_event') is null then
    raise notice 'SKIP T10 customer-event checks: 20261102090000_customer_events.sql not applied';
    return;
  end if;
  insert into t_ids values ('cm', '00000000-0000-4000-8000-000000000006'), ('visitor', '00000000-0000-4000-8000-0000000000d1'), ('sess', '00000000-0000-4000-8000-0000000000d2');
  insert into public.users (id, email, name, is_admin, is_active, credits, role)
  values ((select id from t_ids where k = 'cm'), 'rls-cm@test.local', 'RLS Content', false, true, 0, 'tenant');
  insert into public.admin_memberships (user_id, role, source) values ((select id from t_ids where k = 'cm'), 'content_manager', 'manual');
end $$;

-- T10.1 anonymous visitor: one listing_view row, deduped on repeat, forged types ignored
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  perform public.track_customer_event('listing_view', (select id from t_ids where k = 'visitor'), (select id from t_ids where k = 'sess'), (select id from t_ids where k = 'prop'), '/listing/x', null, '{"category":"Flat"}');
  perform public.track_customer_event('listing_view', (select id from t_ids where k = 'visitor'), (select id from t_ids where k = 'sess'), (select id from t_ids where k = 'prop'), '/listing/x', null, '{}');
  perform public.track_customer_event('contact_unlock', (select id from t_ids where k = 'visitor'), null, (select id from t_ids where k = 'prop'), null, null, '{}');
  perform public.track_customer_event('order', (select id from t_ids where k = 'visitor'), null, null, null, null, '{}');
end $$;
reset role;
do $$
declare n int; u uuid; s text;
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  select count(*), max(user_id::text)::uuid, max(source) into n, u, s from public.customer_events where visitor_id = (select id from t_ids where k = 'visitor');
  if n <> 1 then raise exception 'TEST FAIL: expected 1 anonymous event, found % (dedupe or forged types)', n; end if;
  if u is not null then raise exception 'TEST FAIL: anonymous event has a user_id'; end if;
  if s <> 'client' then raise exception 'TEST FAIL: anonymous event source is %', s; end if;
end $$;
select case when to_regproc('public.track_customer_event') is null then 'SKIP T10.1' else 'PASS T10.1 anon tracks one deduped listing view and cannot forge server events' end;

-- T10.2 plain user: no direct read, admin RPCs denied, inquiry trigger attributes the event
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare n int;
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  select count(*) into n from public.customer_events;
  if n <> 0 then raise exception 'TEST FAIL: plain user can read % customer events', n; end if;
  begin
    perform * from public.admin_customer_daily_stats(now() - interval '7 days', now());
    raise exception 'TEST FAIL: plain user read customer daily stats';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error on plain stats: %', sqlerrm; end if;
  end;
  insert into public.property_inquiries (property_id, name, email, phone, message)
  values ((select id from t_ids where k = 'prop'), 'RLS Plain', 'rls-plain@test.local', '01711111111', 'Is this still available?');
  perform public.track_customer_event('phone_tap', (select id from t_ids where k = 'visitor'), (select id from t_ids where k = 'sess'), (select id from t_ids where k = 'prop'), '/listing/x', null, '{"placement":"sidebar"}');
end $$;
reset role;
do $$
declare n int;
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  select count(*) into n from public.customer_events where event_type = 'inquiry' and source = 'trigger' and user_id = (select id from t_ids where k = 'plain');
  if n <> 1 then raise exception 'TEST FAIL: inquiry trigger wrote % events for plain', n; end if;
  select count(*) into n from public.customer_events where event_type = 'phone_tap' and user_id = (select id from t_ids where k = 'plain') and visitor_id = (select id from t_ids where k = 'visitor');
  if n <> 1 then raise exception 'TEST FAIL: signed-in phone tap not stamped with user and visitor (%)', n; end if;
end $$;
select case when to_regproc('public.track_customer_event') is null then 'SKIP T10.2' else 'PASS T10.2 plain user cannot read events; inquiry trigger and signed-in tap are attributed' end;

-- T10.3 finance (users.view): stats, list, timeline (stitched anonymous view), top listings
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
set local role authenticated;
do $$
declare n int; r record;
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  select count(*) into n from public.admin_customer_daily_stats(now() - interval '1 day', now() + interval '1 day');
  if n < 1 then raise exception 'TEST FAIL: finance got no daily stats rows'; end if;
  select * into r from public.admin_customer_range_totals(now() - interval '1 day', now() + interval '1 day');
  if r.listing_views < 1 or r.inquiries < 1 or r.phone_taps < 1 then raise exception 'TEST FAIL: range totals missing events: %', to_jsonb(r); end if;
  if r.anonymous_visitors < 1 then raise exception 'TEST FAIL: anonymous visitor not counted: %', to_jsonb(r); end if;
  select count(*) into n from public.admin_customer_list(null, now() - interval '1 day', now() + interval '1 day', true, 'last_seen', 'desc', 50, 0) l where l.id = (select id from t_ids where k = 'plain') and l.inquiries = 1 and l.phone_taps = 1;
  if n <> 1 then raise exception 'TEST FAIL: customer list does not show plain with 1 inquiry and 1 tap'; end if;
  select count(*) into n from public.admin_customer_list('rls-plain', null, null, false, 'name', 'asc', 50, 0);
  if n <> 1 then raise exception 'TEST FAIL: customer search by email returned % rows', n; end if;
  select count(*) into n from public.admin_customer_timeline((select id from t_ids where k = 'plain'), null, 100, 0) t where t.event_type = 'listing_view' and t.user_id is null;
  if n <> 1 then raise exception 'TEST FAIL: anonymous listing view not stitched into the timeline (%)', n; end if;
  select count(*) into n from public.admin_top_viewed_listings(now() - interval '1 day', now() + interval '1 day', 10) t where t.property_id = (select id from t_ids where k = 'prop') and t.views = 1 and t.phone_taps = 1;
  if n <> 1 then raise exception 'TEST FAIL: top listings missing the fixture listing'; end if;
end $$;
select case when to_regproc('public.track_customer_event') is null then 'SKIP T10.3' else 'PASS T10.3 finance reads stats, list, stitched timeline and top listings' end;

-- T10.4 content_manager (no users.view) is denied
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'cm'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'cm'), true);
do $$
begin
  if to_regproc('public.track_customer_event') is null then return; end if;
  begin
    perform * from public.admin_customer_list(null, null, null, true, 'last_seen', 'desc', 10, 0);
    raise exception 'TEST FAIL: content_manager read the customer list';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for content_manager: %', sqlerrm; end if;
  end;
end $$;
select case when to_regproc('public.track_customer_event') is null then 'SKIP T10.4' else 'PASS T10.4 content_manager is denied customer data' end;
reset role;

-- ---------------------------------------------------------------------------
-- T11. customer orders (20261116090000_customer_orders.sql). Skipped until the
--      migration is applied. Core co_* functions are called as the table owner
--      (what the Edge Function does with the service role); the admin wrappers
--      are called as authenticated users.
-- ---------------------------------------------------------------------------
create temp table t_co (k text primary key, id uuid not null);
grant select, insert on t_co to public;

create function pg_temp.co_expect(p_sql text, p_prefix text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm like p_prefix || '%' then return; end if;
    raise exception 'TEST FAIL: expected % but got "%" from: %', p_prefix, sqlerrm, p_sql;
  end;
  raise exception 'TEST FAIL: expected % but the statement succeeded: %', p_prefix, p_sql;
end $$;

-- T11.1 create: server-side charge, derived fields, idempotency, duplicate warning, validation
do $$
declare r jsonb; o jsonb; r2 jsonb;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  r := public.co_create_order('api_agent', null, 'agent-1',
    '{"type":"HOUSE_SEARCH","customer_name":"Rahim Uddin","customer_phone":"+8801712345678","source":"messenger","area":"Mirpur 10,  Kazipara","rooms":2,"budget_min":10000,"budget_max":15000,"move_in_date":"2026-12-01","tenant_type":"Family"}',
    'thread-1-20261116', false);
  o := r -> 'order';
  if not (r ->> 'created')::boolean then raise exception 'TEST FAIL: first create not flagged created'; end if;
  if o ->> 'order_no' !~ '^NT-[0-9]{4}-[0-9]{4}$' then raise exception 'TEST FAIL: order_no is %', o ->> 'order_no'; end if;
  if o ->> 'status' <> 'PENDING' or (o ->> 'service_charge_bdt')::int <> 500 then raise exception 'TEST FAIL: new order status/charge: %', o; end if;
  if o ->> 'payment_status' <> 'PENDING' or (o ->> 'amount_paid')::int <> 0 or (o ->> 'amount_due')::int <> 500
     or o ->> 'payment_verification' <> 'UNVERIFIED' or (o ->> 'listings_found_count')::int <> 0 then
    raise exception 'TEST FAIL: new order derived fields: %', o;
  end if;
  if o ->> 'customer_phone' <> '01712345678' or o ->> 'created_via' <> 'ai_agent' or o ->> 'tenant_type' <> 'family' then
    raise exception 'TEST FAIL: normalisation / created_via: %', o;
  end if;
  insert into t_co values ('a', (o ->> 'id')::uuid);

  r2 := public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"Someone Else","customer_phone":"01812345678"}', 'thread-1-20261116', false);
  if (r2 ->> 'created')::boolean or r2 -> 'order' ->> 'id' <> o ->> 'id' then raise exception 'TEST FAIL: idempotent retry created a second order'; end if;
end $$;
do $$
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-2', '{"customer_name":"Rahim","customer_phone":"01712345678","area":"mirpur 10, kazipara"}', null, false)$q$, 'ADMIN_CONFLICT');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"01712345679","service_charge_bdt":50}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"01712345679","amount_paid":500}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"01712345679","type":"PAID_AD"}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"No Contact"}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_phone":"01712345679"}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"0171234"}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"01712345679","move_in_date":"2026-02-31"}', null, false)$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"X","customer_phone":"01712345679","budget_min":20000,"budget_max":10000}', null, false)$q$, 'ADMIN_VALIDATION');
  -- "Create anyway" is allowed (warn, not hard-block).
  insert into t_co select 'dup', (public.co_create_order('api_agent', null, 'agent-2', '{"customer_name":"Rahim","customer_phone":"01712345678","area":"Mirpur 10, Kazipara"}', null, true) -> 'order' ->> 'id')::uuid;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.1' else 'PASS T11.1 create: 500 BDT server charge, derived fields, idempotent retry, duplicate warning, validation' end;

-- T11.2 status machine incl. AI <-> human handover
do $$
declare a uuid; o jsonb; n int;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  select id into a from t_co where k = 'a';
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'PAYMENT_VERIFIED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_admin', null, 'admin-1', %L, 'PAYMENT_VERIFIED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'PAYMENT_CLAIMED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'COMPLETED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'PENDING', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'SEARCHING_BY_AI', '  ')$q$, a), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'NOT_A_STATUS', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');

  o := public.co_set_status('api_agent', null, 'agent-1', a, 'searching_by_ai', 'AI search started') -> 'order';
  if o ->> 'status' <> 'SEARCHING_BY_AI' or o ->> 'search_mode' <> 'AI' then raise exception 'TEST FAIL: AI search state: %', o; end if;
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_admin', null, 'admin-1', %L, 'SEARCHING_BY_HUMAN', 'escalated')$q$, a), 'ADMIN_VALIDATION');
  o := public.co_set_status('api_admin', null, 'admin-1', a, 'SEARCHING_BY_HUMAN', 'Customer asked for a human', 'Mosiur') -> 'order';
  if o ->> 'search_mode' <> 'HUMAN' or o ->> 'search_taken_over_by' <> 'Mosiur' then raise exception 'TEST FAIL: human handover state: %', o; end if;
  o := public.co_set_status('api_admin', null, 'admin-1', a, 'SEARCHING_BY_AI', 'Handing a stalled search back to AI') -> 'order';
  if o ->> 'search_mode' <> 'AI' or o ->> 'search_taken_over_by' is not null then raise exception 'TEST FAIL: hand-back state: %', o; end if;

  select count(*) into n from public.customer_order_status_history where order_id = a;
  if n <> 4 then raise exception 'TEST FAIL: expected 4 history rows (create + 3 handovers), found %', n; end if;
  select count(*) into n from public.customer_order_status_history where order_id = a and to_status = 'SEARCHING_BY_HUMAN' and taken_over_by = 'Mosiur' and actor_label = 'admin-1';
  if n <> 1 then raise exception 'TEST FAIL: handover row does not record who took over'; end if;
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'MATCHED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'REFUND_REQUESTED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.2' else 'PASS T11.2 status machine rejects illegal moves; AI <-> human handover is recorded' end;

-- T11.3 payment claims: amount required, partial maths, claim never verifies, human-only verify
do $$
declare a uuid; o jsonb; c1 uuid; c2 uuid; c3 uuid;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  select id into a from t_co where k = 'a';
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, null, '9HX7K2M4P1')$q$, a), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, 0, '9HX7K2M4P1')$q$, a), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, 500)$q$, a), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, 500, null, '12a4')$q$, a), 'ADMIN_VALIDATION');

  o := public.co_record_payment_claim('api_agent', null, 'agent-1', a, 200, null, '3456');
  c1 := (o ->> 'claim_id')::uuid; o := o -> 'order';
  if o ->> 'payment_status' <> 'PARTIAL_PAID' or (o ->> 'amount_paid')::int <> 200 or (o ->> 'amount_due')::int <> 300
     or o ->> 'status' <> 'PAYMENT_CLAIMED' or o ->> 'payment_verification' <> 'CLAIMED' then
    raise exception 'TEST FAIL: partial payment state: %', o;
  end if;
  o := public.co_record_payment_claim('api_agent', null, 'agent-1', a, 300, '9hx7k2m4p1', null);
  c2 := (o ->> 'claim_id')::uuid; o := o -> 'order';
  if o ->> 'payment_status' <> 'PAID' or (o ->> 'amount_paid')::int <> 500 or (o ->> 'amount_due')::int <> 0
     or o ->> 'payment_verification' <> 'CLAIMED' or (o ->> 'contact_unlocked')::boolean or (o ->> 'overpaid')::boolean then
    raise exception 'TEST FAIL: fully claimed (unverified) state: %', o;
  end if;
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, 100, '9HX7K2M4P1')$q$, a), 'ADMIN_CONFLICT');

  -- claim vs verify separation
  perform pg_temp.co_expect(format($q$select public.co_review_payment_claim('api_agent', null, 'agent-1', %L, 'verify')$q$, c1), 'ADMIN_PERMISSION_DENIED');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'COMPLETED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_review_payment_claim('api_admin', null, 'admin-1', %L, 'reject')$q$, c1), 'ADMIN_VALIDATION');

  o := public.co_review_payment_claim('api_admin', null, 'admin-1', c1, 'verify') -> 'order';
  if o ->> 'status' <> 'PAYMENT_CLAIMED' or o ->> 'payment_verification' <> 'CLAIMED' or (o ->> 'contact_unlocked')::boolean
     or (o ->> 'amount_paid')::int <> 500 or (o ->> 'amount_verified')::int <> 200 then
    raise exception 'TEST FAIL: a verified PARTIAL payment must not verify or unlock the order: %', o;
  end if;
  o := public.co_review_payment_claim('api_admin', null, 'admin-1', c2, 'verify') -> 'order';
  if o ->> 'status' <> 'PAYMENT_VERIFIED' or o ->> 'payment_verification' <> 'VERIFIED' or not (o ->> 'contact_unlocked')::boolean
     or (o ->> 'amount_paid')::int <> 500 or o ->> 'payment_verified_at' is null then
    raise exception 'TEST FAIL: fully verified state: %', o;
  end if;
  perform pg_temp.co_expect(format($q$select public.co_review_payment_claim('api_admin', null, 'admin-1', %L, 'verify')$q$, c2), 'ADMIN_CONFLICT');

  -- overpayment is accepted and flagged, and does not move a verified order back
  o := public.co_record_payment_claim('api_agent', null, 'agent-1', a, 100, null, '9999');
  c3 := (o ->> 'claim_id')::uuid; o := o -> 'order';
  if not (o ->> 'overpaid')::boolean or o ->> 'status' <> 'PAYMENT_VERIFIED' or (o ->> 'amount_due')::int <> 0 then
    raise exception 'TEST FAIL: overpayment state: %', o;
  end if;
  o := public.co_review_payment_claim('api_admin', null, 'admin-1', c3, 'reject', 'Not received') -> 'order';
  if (o ->> 'overpaid')::boolean or (o ->> 'amount_paid')::int <> 500 or o ->> 'status' <> 'PAYMENT_VERIFIED' then
    raise exception 'TEST FAIL: rejected claim still counted: %', o;
  end if;
end $$;
do $$
declare b uuid; o jsonb; c uuid;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  o := public.co_create_order('api_agent', null, 'agent-1', '{"customer_name":"Karim","facebook_thread_url":"https://www.facebook.com/messages/t/123"}', null, false) -> 'order';
  b := (o ->> 'id')::uuid;
  insert into t_co values ('b', b);
  perform public.co_set_status('api_agent', null, 'agent-1', b, 'REQUIREMENTS_COLLECTED', 'Requirements complete');
  perform public.co_set_status('api_agent', null, 'agent-1', b, 'PAYMENT_INTERESTED', 'Customer said: bKash number din');
  o := public.co_record_payment_claim('api_agent', null, 'agent-1', b, 500, 'ABC1234567');
  c := (o ->> 'claim_id')::uuid;
  o := public.co_review_payment_claim('api_admin', null, 'admin-1', c, 'reject', 'TrxID not found in bKash') -> 'order';
  if o ->> 'status' <> 'PAYMENT_FAILED' or o ->> 'payment_status' <> 'PENDING' or (o ->> 'amount_due')::int <> 500
     or o ->> 'payment_verification' <> 'UNVERIFIED' then
    raise exception 'TEST FAIL: rejected sole claim state: %', o;
  end if;
  perform public.co_set_status('api_agent', null, 'agent-1', b, 'CANCELLED', 'Customer stopped replying');
  perform pg_temp.co_expect(format($q$select public.co_record_payment_claim('api_agent', null, 'agent-1', %L, 500, 'ZZZ1234567')$q$, b), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'PENDING', 'reopen')$q$, b), 'ADMIN_PERMISSION_DENIED');
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.3' else 'PASS T11.3 payments: amount required, partial maths, claim never verifies, verified partial stays locked, reject -> PAYMENT_FAILED' end;

-- T11.4 matches drive the listings-found counts; refund path; agent limits
do $$
declare a uuid; o jsonb; m1 uuid;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  select id into a from t_co where k = 'a';
  perform pg_temp.co_expect(format($q$select public.co_add_match('api_agent', null, 'agent-1', %L, '{"general_location":"Mirpur 10"}')$q$, a), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.co_add_match('api_agent', null, 'agent-1', %L, '{"reference_id":"R-1","listings_found_count":9}')$q$, a), 'ADMIN_VALIDATION');
  o := public.co_add_match('api_agent', null, 'agent-1', a, '{"reference_id":"R-1","general_location":"Mirpur 10","rent":14000,"verification_status":"unverified","owner_contact_phone":"01911111111","exact_address":"House 5, Road 2"}');
  m1 := (o ->> 'match_id')::uuid;
  o := public.co_add_match('api_agent', null, 'agent-1', a, '{"reference_id":"R-2","general_location":"Kazipara","rent":13000,"verification_status":"verified"}') -> 'order';
  if (o ->> 'listings_found_count')::int <> 2 or (o ->> 'listings_verified_count')::int <> 1 or (o ->> 'listings_unverified_count')::int <> 1 then
    raise exception 'TEST FAIL: listings counts after 2 matches: %', o;
  end if;
  perform pg_temp.co_expect(format($q$select public.co_add_match('api_agent', null, 'agent-1', %L, '{"reference_id":"r-1"}')$q$, a), 'ADMIN_CONFLICT');
  o := public.co_update_match('api_admin', null, 'admin-1', m1, '{"owner_permission":true,"verification_status":"verified"}') -> 'order';
  if (o ->> 'listings_verified_count')::int <> 2 then raise exception 'TEST FAIL: verified count after update: %', o; end if;
  if not exists (select 1 from public.customer_order_matches where id = m1 and owner_permission and owner_permission_recorded_by = 'admin-1') then
    raise exception 'TEST FAIL: owner permission not recorded with its actor';
  end if;
  o := public.co_update_match('api_admin', null, 'admin-1', m1, '{"removed":true}') -> 'order';
  if (o ->> 'listings_found_count')::int <> 1 then raise exception 'TEST FAIL: removed match still counted: %', o; end if;

  -- paid + verified order: search continues, then refund path
  o := public.co_set_status('api_admin', null, 'admin-1', a, 'SEARCHING_BY_HUMAN', 'Search continues after payment', 'Mosiur') -> 'order';
  if o ->> 'status' <> 'SEARCHING_BY_HUMAN' or o ->> 'payment_verification' <> 'VERIFIED' or not (o ->> 'contact_unlocked')::boolean then
    raise exception 'TEST FAIL: paid + verified + searching by human state: %', o;
  end if;
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'CANCELLED', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  perform public.co_set_status('api_agent', null, 'agent-1', a, 'REFUND_REQUESTED', 'No suitable property within 7 days');
  if (public.co_enriched(a) ->> 'contact_unlocked')::boolean then raise exception 'TEST FAIL: contact still unlocked during a refund'; end if;
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_agent', null, 'agent-1', %L, 'REFUNDED', 'x')$q$, a), 'ADMIN_PERMISSION_DENIED');
  perform public.co_set_status('api_admin', null, 'admin-1', a, 'REFUNDED', 'bKash returned by staff');
  perform pg_temp.co_expect(format($q$select public.co_set_status('api_admin', null, 'admin-1', %L, 'SEARCHING_BY_AI', 'x')$q$, a), 'ADMIN_INVALID_TRANSITION');
  if jsonb_array_length(public.co_timeline(a)) < 10 then raise exception 'TEST FAIL: timeline is missing entries'; end if;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.4' else 'PASS T11.4 listings counts derive from matches; refund path; agent cannot refund or reopen' end;

-- T11.5 append-only logs, no hard delete, soft delete only for admin scope
do $$
declare a uuid; d uuid;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  select id into a from t_co where k = 'a';
  select id into d from t_co where k = 'dup';
  perform public.co_add_note('api_agent', null, 'agent-1', a, 'Customer asked not to be messaged unless a verified match is found');
  perform pg_temp.co_expect($q$update public.customer_order_status_history set reason = 'tampered'$q$, 'ADMIN_CONFLICT');
  perform pg_temp.co_expect($q$delete from public.customer_order_notes$q$, 'ADMIN_CONFLICT');
  perform pg_temp.co_expect($q$delete from public.customer_order_activity$q$, 'ADMIN_CONFLICT');
  perform pg_temp.co_expect($q$delete from public.customer_orders$q$, 'ADMIN_CONFLICT');
  perform pg_temp.co_expect(format($q$select public.co_soft_delete('api_agent', null, 'agent-1', %L, 'x')$q$, d), 'ADMIN_PERMISSION_DENIED');
  perform public.co_soft_delete('api_admin', null, 'admin-1', d, 'Created by mistake');
  if not exists (select 1 from public.customer_orders where id = d and deleted_at is not null and deleted_by_label = 'admin-1') then
    raise exception 'TEST FAIL: soft delete did not mark the row';
  end if;
  perform pg_temp.co_expect(format($q$select public.co_add_note('api_agent', null, 'agent-1', %L, 'x')$q$, d), 'ADMIN_NOT_FOUND');
  if not public.co_rate_limit_hit('rls-test-key', 2) or not public.co_rate_limit_hit('rls-test-key', 2) or public.co_rate_limit_hit('rls-test-key', 2) then
    raise exception 'TEST FAIL: rate limiter did not stop the third hit';
  end if;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.5' else 'PASS T11.5 logs are append-only, orders are soft-deleted only, rate limit trips' end;

-- T11.6 website orders are mirrored as customer-created
do $$
declare l uuid := gen_random_uuid(); o public.customer_orders%rowtype;
begin
  if to_regclass('public.customer_orders') is null then return; end if;
  insert into public.orders (id, user_id, division, district, area, category, rooms, max_budget, cost, status)
  values (l, (select id from t_ids where k = 'plain'), 'Dhaka', 'Dhaka', 'Uttara', 'Family', 3, 20000, 1000, 'pending_payment');
  select * into o from public.customer_orders where legacy_order_id = l;
  if not found then raise exception 'TEST FAIL: website order was not mirrored'; end if;
  if o.created_via <> 'customer' or o.source <> 'website' or o.status <> 'PENDING' or o.service_charge_bdt <> 1000
     or o.customer_user_id <> (select id from t_ids where k = 'plain') or o.rooms <> 3 then
    raise exception 'TEST FAIL: mirrored order fields: %', to_jsonb(o);
  end if;
  if public.co_mirror_legacy_order(l) <> o.id then raise exception 'TEST FAIL: mirror is not idempotent'; end if;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.6' else 'PASS T11.6 website order mirrored as created_via = customer with the website charge' end;

-- T11.7 clients: anon and plain users get nothing; core functions are not client-executable
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
begin
  if to_regclass('public.customer_order_transitions') is null then return; end if;
  begin
    perform count(*) from public.customer_orders;
    raise exception 'TEST FAIL: anon can read customer_orders';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.co_create_order('api_admin', null, 'x', '{"customer_name":"X","customer_phone":"01712345670"}');
    raise exception 'TEST FAIL: anon executed co_create_order';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.admin_customer_order_counts();
    raise exception 'TEST FAIL: anon executed admin_customer_order_counts';
  exception when insufficient_privilege then null;
  end;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare n int;
begin
  if to_regclass('public.customer_order_transitions') is null then return; end if;
  select count(*) into n from public.customer_orders;
  if n <> 0 then raise exception 'TEST FAIL: plain user can read % customer orders', n; end if;
  select count(*) into n from public.customer_orders_enriched;
  if n <> 0 then raise exception 'TEST FAIL: plain user can read % enriched orders', n; end if;
  begin
    perform public.co_review_payment_claim('api_admin', null, 'x', gen_random_uuid(), 'verify');
    raise exception 'TEST FAIL: authenticated executed co_review_payment_claim';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.admin_customer_order_create('{"customer_name":"X","customer_phone":"01712345670"}');
    raise exception 'TEST FAIL: plain user created an order';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for plain create: %', sqlerrm; end if;
  end;
  begin
    insert into public.customer_order_notes (order_id, body, actor_type, actor_label) values ((select id from t_co where k = 'a'), 'x', 'admin', 'x');
    raise exception 'TEST FAIL: authenticated inserted a note directly';
  exception when insufficient_privilege then null;
  end;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.7' else 'PASS T11.7 anon and plain users cannot read or write customer orders' end;

-- T11.8 moderator (orders.manage, no payments.review): manages orders, cannot verify; finance verifies
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'mod'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'mod'), true);
do $$
declare r jsonb; o jsonb; n int; cid uuid;
begin
  if to_regclass('public.customer_order_transitions') is null then return; end if;
  r := public.admin_customer_order_create('{"customer_name":"Dashboard Customer","customer_phone":"01612345678","area":"Uttara","rooms":3}');
  o := r -> 'row';
  if o ->> 'created_via' <> 'human_agent' or o ->> 'source' <> 'manual' or o ->> 'created_by_label' <> 'RLS Mod' or r ->> 'audit_id' is null then
    raise exception 'TEST FAIL: dashboard create: %', r;
  end if;
  insert into t_co values ('c', (o ->> 'id')::uuid);
  select count(*) into n from public.customer_orders_enriched where deleted_at is null;
  if n < 3 then raise exception 'TEST FAIL: moderator sees only % orders', n; end if;
  perform public.admin_customer_order_set_status((o ->> 'id')::uuid, 'REQUIREMENTS_COLLECTED', 'Requirements confirmed by phone');
  perform public.admin_customer_order_set_status((o ->> 'id')::uuid, 'PAYMENT_INTERESTED', 'Customer agreed to pay');
  perform public.admin_customer_order_assign((o ->> 'id')::uuid, (select id from t_ids where k = 'mod'));
  begin
    perform public.admin_customer_order_assign((o ->> 'id')::uuid, (select id from t_ids where k = 'plain'));
    raise exception 'TEST FAIL: order assigned to a non-admin';
  exception when others then
    if sqlerrm not like 'ADMIN_VALIDATION%' then raise exception 'TEST FAIL: unexpected error assigning to plain: %', sqlerrm; end if;
  end;
  r := public.admin_customer_order_record_claim((o ->> 'id')::uuid, 500, 'MODTRX1234');
  if r -> 'row' ->> 'status' <> 'PAYMENT_CLAIMED' or r -> 'row' ->> 'payment_verification' <> 'CLAIMED' then
    raise exception 'TEST FAIL: dashboard claim state: %', r;
  end if;
  select id into cid from public.customer_order_payment_claims where order_id = (o ->> 'id')::uuid;
  begin
    perform public.admin_customer_order_review_claim(cid, 'verify');
    raise exception 'TEST FAIL: moderator verified a payment';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for moderator verify: %', sqlerrm; end if;
  end;
  begin
    perform public.admin_customer_order_delete((o ->> 'id')::uuid, 'x');
    raise exception 'TEST FAIL: moderator deleted an order';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for moderator delete: %', sqlerrm; end if;
  end;
  if (public.admin_customer_order_counts() ->> 'awaiting_verification')::int < 1 then raise exception 'TEST FAIL: counts miss the open claim'; end if;
end $$;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
do $$
declare r jsonb; d jsonb; cid uuid; c uuid;
begin
  if to_regclass('public.customer_order_transitions') is null then return; end if;
  select id into c from t_co where k = 'c';
  select id into cid from public.customer_order_payment_claims where order_id = c;
  r := public.admin_customer_order_review_claim(cid, 'verify');
  if r -> 'row' ->> 'status' <> 'PAYMENT_VERIFIED' or r -> 'row' ->> 'payment_verification' <> 'VERIFIED' or r ->> 'audit_id' is null then
    raise exception 'TEST FAIL: finance verify: %', r;
  end if;
  d := public.admin_customer_order_detail(c);
  if jsonb_array_length(d -> 'claims') <> 1 or d -> 'claims' -> 0 ->> 'reviewed_by_label' <> 'RLS Fin' or jsonb_array_length(d -> 'timeline') < 5 then
    raise exception 'TEST FAIL: order detail: %', d;
  end if;
end $$;
reset role;
do $$
declare n int;
begin
  if to_regclass('public.customer_order_transitions') is null then return; end if;
  select count(*) into n from public.admin_audit_log where entity_type = 'customer_order' and action = 'customer_order.payment_verify'
    and actor_id = (select id from t_ids where k = 'fin');
  if n <> 1 then raise exception 'TEST FAIL: verify not in the admin audit log (%)', n; end if;
  select count(*) into n from public.customer_order_activity where actor_type = 'api_agent' and actor_label = 'agent-1';
  if n < 5 then raise exception 'TEST FAIL: API writes do not record the key label (%)', n; end if;
end $$;
select case when to_regclass('public.customer_orders') is null then 'SKIP T11.8' else 'PASS T11.8 moderator manages orders but cannot verify or delete; finance verifies; every write records its actor' end;

-- ---------------------------------------------------------------------------
-- T12. Order Home API for the Muse agents (20261201090000_order_home_agent_api.sql).
--      Skipped until the migration is applied. The agent_* functions are called
--      as the table owner, which is what the Edge Function's service role does.
-- ---------------------------------------------------------------------------
-- T12.1 place an order, retry it, ask for its payment link, pay the link
do $$
declare
  r jsonb; r2 jsonb; l jsonb; l2 jsonb; v jsonb; p jsonb; oid uuid; n int;
  co public.customer_orders%rowtype;
  fee int;
  body jsonb;
begin
  if to_regclass('public.order_contacts') is null then return; end if;
  fee := (public.order_home_pricing() ->> 'payable_bdt')::int;
  body := jsonb_build_object(
    'customer_name', ' Karim  Test ', 'customer_phone', '+8801912345670', 'facebook_thread_url', 'https://www.facebook.com/messages/t/9',
    'division', 'dhaka', 'district', 'Dhaka', 'area', 'Mirpur', 'category', 'family', 'gender', 'Any', 'rooms', 2,
    'bath_room', '5+', 'move_in_date', ((now() at time zone 'Asia/Dhaka')::date + 14)::text, 'max_budget', 15000,
    'kitchen_facility', 'attached', 'notes', 'Near metro',
    'extra_locations', jsonb_build_array(jsonb_build_object('division', 'Dhaka', 'district', 'Dhaka', 'area', 'Uttara')));

  r := public.agent_create_home_order('muse-1', body, 'muse-thread-9', false);
  oid := (r -> 'order' ->> 'id')::uuid;
  if not (r ->> 'created')::boolean or (r ->> 'paid')::boolean or r -> 'payment_link' <> 'null'::jsonb then
    raise exception 'TEST FAIL: new home order flags: %', r;
  end if;
  if r -> 'order' ->> 'status' <> 'pending_payment' or (r -> 'order' ->> 'cost')::int <> fee or r -> 'order' ->> 'package' <> '7_days' then
    raise exception 'TEST FAIL: new home order status/cost: %', r -> 'order';
  end if;
  if r -> 'order' ->> 'division' <> 'Dhaka' or r -> 'order' ->> 'category' <> 'Family' or r -> 'order' ->> 'customer_name' <> 'Karim Test'
     or r -> 'order' ->> 'customer_phone' <> '01912345670' or r -> 'order' ->> 'created_by_label' <> 'muse-1'
     or r -> 'order' ->> 'source' <> 'messenger' or r -> 'order' ? 'idempotency_key' then
    raise exception 'TEST FAIL: new home order normalisation: %', r -> 'order';
  end if;
  if r ->> 'order_no' !~ '^NT-[0-9]{4}-[0-9]{4,}$' then raise exception 'TEST FAIL: home order not mirrored: %', r; end if;

  p := (r -> 'order' ->> 'additional_preferences')::jsonb;
  if p ->> 'version' <> 'order_preferences_v1' or p -> 'primaryRequirements' ->> 'bathRoom' <> '5+'
     or p -> 'additionalRequirements' ->> 'kitchenFacility' <> 'Attached' or p ->> 'notes' <> 'Near metro'
     or p -> 'extraLocations' -> 0 ->> 'area' <> 'Uttara' then
    raise exception 'TEST FAIL: stored preferences: %', p;
  end if;

  select * into co from public.customer_orders where legacy_order_id = oid;
  if co.source <> 'messenger' or co.created_via <> 'ai_agent' or co.created_by_label <> 'muse-1'
     or co.customer_phone <> '01912345670' or co.customer_name <> 'Karim Test' or co.service_charge_bdt <> fee then
    raise exception 'TEST FAIL: mirrored home order: %', to_jsonb(co);
  end if;

  r2 := public.agent_create_home_order('muse-1', body || '{"customer_name":"Someone Else"}', 'muse-thread-9', false);
  if (r2 ->> 'created')::boolean or r2 -> 'order' ->> 'id' <> oid::text then raise exception 'TEST FAIL: idempotent retry made a second home order'; end if;

  if public.agent_home_order_resolve(r ->> 'order_no') <> oid or public.agent_home_order_resolve(oid::text) <> oid then
    raise exception 'TEST FAIL: order reference did not resolve';
  end if;
  if jsonb_array_length(public.agent_home_orders_by_phone('01912345670')) <> 1 then raise exception 'TEST FAIL: orders by phone'; end if;

  l := public.agent_home_order_payment_link('muse-1', oid);
  if not (l ->> 'link_created')::boolean or (l -> 'payment_link' ->> 'amount_bdt')::int <> fee or l -> 'payment_link' ->> 'status' <> 'ACTIVE' then
    raise exception 'TEST FAIL: payment link: %', l;
  end if;
  l2 := public.agent_home_order_payment_link('muse-1', oid);
  if (l2 ->> 'link_created')::boolean or l2 -> 'payment_link' ->> 'code' <> l -> 'payment_link' ->> 'code' then
    raise exception 'TEST FAIL: a second payment link was made: %', l2;
  end if;
  select count(*) into n from public.payment_links where customer_order_id = co.id;
  if n <> 1 then raise exception 'TEST FAIL: % payment links on the order', n; end if;

  update public.payment_links set status = 'PAID', paid_at = now() where code = l -> 'payment_link' ->> 'code';
  v := public.agent_home_order_view(oid);
  if v -> 'order' ->> 'status' <> 'pending' or not (v ->> 'paid')::boolean or v -> 'payment_link' ->> 'status' <> 'PAID' then
    raise exception 'TEST FAIL: a paid link did not pay the order: %', v;
  end if;
  insert into t_co values ('home', oid);
end $$;
do $$
declare oid uuid; d text := ((now() at time zone 'Asia/Dhaka')::date + 14)::text; base text;
begin
  if to_regclass('public.order_contacts') is null then return; end if;
  select id into oid from t_co where k = 'home';
  base := format('"customer_name":"Karim","customer_phone":"01912345670","division":"Dhaka","district":"dhaka","category":"Family","gender":"Any","rooms":2,"move_in_date":"%s","max_budget":15000', d);
  -- A paid order takes no second link.
  perform pg_temp.co_expect(format($q$select public.agent_home_order_payment_link('muse-1', %L)$q$, oid), 'ADMIN_CONFLICT');
  -- Same customer, same area, order still open.
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":" mirpur "}', null, false)$q$, base), 'ADMIN_CONFLICT');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani","cost":1}', null, false)$q$, base), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani","status":"confirmed"}', null, false)$q$, base), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani","kitchen_facility":"Huge"}', null, false)$q$, base), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s}', null, false)$q$, base), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani"}', null, false)$q$, replace(base, '01912345670', '0191234')), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani"}', null, false)$q$, replace(base, d, '2020-01-01')), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format($q$select public.agent_create_home_order('muse-1', '{%s,"area":"Banani"}', null, false)$q$, replace(base, '"Dhaka","district"', '"Texas","district"')), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.agent_home_order_resolve('NT-2000-0001')$q$, 'ADMIN_NOT_FOUND');
  -- "Create anyway" is allowed.
  if not (public.agent_create_home_order('muse-1', format('{%s,"area":"Mirpur"}', base)::jsonb, null, true) ->> 'created')::boolean then
    raise exception 'TEST FAIL: confirm_duplicate did not create the order';
  end if;
end $$;
select case when to_regclass('public.order_contacts') is null then 'SKIP T12.1' else 'PASS T12.1 home order: server price, mirror, idempotent retry, duplicate warning, one payment link, paid link pays the order' end;

-- T12.2 a signed-in customer can neither read the contacts nor call the agent functions
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare n int; q text; denied boolean;
begin
  if to_regclass('public.order_contacts') is null then return; end if;
  select count(*) into n from public.order_contacts;
  if n <> 0 then raise exception 'TEST FAIL: a customer can read % order contacts', n; end if;
  -- Inline instead of pg_temp.co_expect: a switched role may not use the session's temp schema.
  foreach q in array array[
    $q$insert into public.order_contacts (order_id, customer_name, customer_phone, created_by_label) values (gen_random_uuid(), 'X', '01712345678', 'x')$q$,
    $q$select public.agent_create_home_order('muse-1', '{}', null, false)$q$,
    $q$select public.agent_home_order_payment_link('muse-1', gen_random_uuid())$q$,
    $q$select public.agent_home_orders_by_phone('01912345670')$q$,
    $q$select public.agent_home_order_view(gen_random_uuid())$q$
  ] loop
    begin
      execute q;
      denied := false;
    exception when insufficient_privilege then
      denied := true;
    end;
    if not denied then raise exception 'TEST FAIL: a customer was allowed to run: %', q; end if;
  end loop;
end $$;
reset role;
select case when to_regclass('public.order_contacts') is null then 'SKIP T12.2' else 'PASS T12.2 order contacts and the agent functions are closed to signed-in customers' end;

-- ---------------------------------------------------------------------------
-- T13. promo popup (20261206090000_promo_popup.sql). Skipped until the migration is applied or
--      streamed with --dry-run-promo-popup. Uses its own content_manager fixture.
-- ---------------------------------------------------------------------------
create function pg_temp.has_promo_popup() returns boolean language sql stable as $$
  select exists (select 1 from pg_attribute where attrelid = 'public.site_settings'::regclass and attname = 'promo_popup' and not attisdropped)
$$;
grant execute on function pg_temp.has_promo_popup() to public;

do $$
begin
  if not pg_temp.has_promo_popup() then
    raise notice 'SKIP T13 promo popup checks: 20261206090000_promo_popup.sql not applied';
    return;
  end if;
  insert into t_ids values ('promo_cm', '00000000-0000-4000-8000-0000000000e1');
  insert into public.users (id, email, name, is_admin, is_active, credits, role)
  values ((select id from t_ids where k = 'promo_cm'), 'rls-promo-cm@test.local', 'RLS Promo Content', false, true, 0, 'tenant');
  insert into public.admin_memberships (user_id, role, source) values ((select id from t_ids where k = 'promo_cm'), 'content_manager', 'manual');
end $$;

-- T13.1 content_manager saves the popup; unknown keys are dropped, the version is stamped, bad values are refused
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'promo_cm'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'promo_cm'), true);
do $$
declare r jsonb; p jsonb; q text; refused boolean;
begin
  if not exists (select 1 from t_ids where k = 'promo_cm') then return; end if;
  r := public.admin_update_site_settings('{"promo_popup": {"enabled": true, "title": " Good News! ", "image_url": "https://db.test.local/storage/v1/object/public/cover-photos/promo/promo_1.webp", "image_path": "promo/promo_1.webp", "cta_label": "Order Now", "cta_url": "/orderhome", "frequency": "daily", "version": "forged", "extra": "x"}}'::jsonb);
  p := r -> 'row' -> 'promo_popup';
  if not (p ->> 'enabled')::boolean or p ->> 'title' <> 'Good News!' or p ->> 'cta_url' <> '/orderhome' or p ->> 'frequency' <> 'daily' then
    raise exception 'TEST FAIL: promo popup not stored as sent: %', p;
  end if;
  if p ? 'extra' or p ->> 'version' = 'forged' or coalesce(p ->> 'version', '') = '' then raise exception 'TEST FAIL: promo popup keys/version not controlled by the server: %', p; end if;
  if (r ->> 'audit_id') is null then raise exception 'TEST FAIL: promo popup save was not audited'; end if;
  foreach q in array array[
    '{"promo_popup": "on"}',
    '{"promo_popup": {"enabled": true}}',
    '{"promo_popup": {"enabled": "yes"}}',
    '{"promo_popup": {"image_url": "http://db.test.local/a.webp"}}',
    '{"promo_popup": {"image_url": "https://db.test.local/a.webp", "cta_url": "javascript:alert(1)"}}',
    '{"promo_popup": {"image_url": "https://db.test.local/a.webp", "cta_url": "//evil.example"}}',
    '{"promo_popup": {"image_url": "https://db.test.local/a.webp", "cta_url": "http://evil.example"}}',
    '{"promo_popup": {"image_url": "https://db.test.local/a.webp", "image_path": "covers/other.webp"}}',
    '{"promo_popup": {"frequency": "hourly"}}'
  ] loop
    begin
      perform public.admin_update_site_settings(q::jsonb);
      refused := false;
    exception when others then
      if sqlerrm not like 'ADMIN_VALIDATION%' then raise exception 'TEST FAIL: unexpected error "%" for %', sqlerrm, q; end if;
      refused := true;
    end;
    if not refused then raise exception 'TEST FAIL: invalid promo popup accepted: %', q; end if;
  end loop;
  -- content_manager still cannot touch settings.manage keys through the same call.
  begin
    perform public.admin_update_site_settings('{"promo_popup": {}, "maintenance_mode": true}'::jsonb);
    raise exception 'TEST FAIL: content_manager changed maintenance_mode';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for content_manager: %', sqlerrm; end if;
  end;
end $$;
select case when not pg_temp.has_promo_popup() then 'SKIP T13.1' else 'PASS T13.1 content_manager saves a validated, server-versioned promo popup' end;

-- T13.2 a signed-in customer can read the popup but cannot change it
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare n int;
begin
  if not pg_temp.has_promo_popup() then return; end if;
  begin
    perform public.admin_update_site_settings('{"promo_popup": {"enabled": false}}'::jsonb);
    raise exception 'TEST FAIL: a customer changed the promo popup';
  exception when others then
    if sqlerrm not like 'ADMIN_PERMISSION_DENIED%' then raise exception 'TEST FAIL: unexpected error for a customer: %', sqlerrm; end if;
  end;
  update public.site_settings set promo_popup = '{}'::jsonb;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'TEST FAIL: a customer updated % site_settings rows directly', n; end if;
end $$;
select case when not pg_temp.has_promo_popup() then 'SKIP T13.2' else 'PASS T13.2 a customer cannot change the promo popup' end;

-- T13.3 an anonymous visitor reads the enabled popup and can neither write it nor call the RPC
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
declare p jsonb; n int; denied boolean;
begin
  if not pg_temp.has_promo_popup() then return; end if;
  select promo_popup into p from public.site_settings order by created_at limit 1;
  if p is null or not coalesce((p ->> 'enabled')::boolean, false) or p ->> 'cta_url' <> '/orderhome' then
    raise exception 'TEST FAIL: a visitor cannot read the live promo popup: %', p;
  end if;
  begin
    update public.site_settings set promo_popup = '{}'::jsonb;
    get diagnostics n = row_count;
    denied := n = 0;
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then raise exception 'TEST FAIL: a visitor updated site_settings'; end if;
  begin
    perform public.admin_update_site_settings('{"promo_popup": {"enabled": false}}'::jsonb);
    denied := false;
  exception when others then
    denied := true;
  end;
  if not denied then raise exception 'TEST FAIL: a visitor changed the promo popup through the RPC'; end if;
end $$;
reset role;
select case when not pg_temp.has_promo_popup() then 'SKIP T13.3' else 'PASS T13.3 visitors read the promo popup and cannot change it' end;

-- ---------------------------------------------------------------------------
-- T14. Listing Stats API (20261207090000_listing_stats_api.sql). Skipped until the migration is
--      applied or streamed with --dry-run-listing-stats. The agent_* functions are called as the
--      table owner, which is what the Edge Function's service role does. The fixture listing
--      'prop' (created in this transaction, put back to pending here) is what the counts must include.
-- ---------------------------------------------------------------------------
update public.properties set status = 'pending', reviewed_at = null, deleted_at = null
 where id = (select id from t_ids where k = 'prop');

-- T14.1 summary, daily and hourly count the fixture listing; empty buckets are present
do $$
declare
  s jsonb; d jsonb; h jsonb; today date := (now() at time zone 'Asia/Dhaka')::date; n int;
begin
  if to_regprocedure('public.agent_listing_stats_summary(text)') is null then
    raise notice 'SKIP T14 listing stats checks: 20261207090000_listing_stats_api.sql not applied';
    return;
  end if;
  s := public.agent_listing_stats_summary('Asia/Dhaka');
  if (s -> 'totals' ->> 'pending')::int < 1 or (s -> 'totals' ->> 'live')::int < (s -> 'totals' ->> 'public')::int
     or (s -> 'created' ->> 'today')::int < 1 or (s -> 'created' ->> 'this_hour')::int < 1
     or (s -> 'today' ->> 'created')::int <> (s -> 'created' ->> 'today')::int
     or (s -> 'today' ->> 'pending_now')::int < 1 or s ->> 'today_date' <> today::text then
    raise exception 'TEST FAIL: listing stats summary: %', s;
  end if;
  if not exists (select 1 from jsonb_array_elements(s -> 'created_today_by_category') c where c ->> 'name' = 'Flat') then
    raise exception 'TEST FAIL: summary categories miss the fixture listing: %', s -> 'created_today_by_category';
  end if;
  select count(*) into n from public.properties where deleted_at is null;
  if (s -> 'totals' ->> 'live')::int <> n then raise exception 'TEST FAIL: summary live total % <> %', s -> 'totals' ->> 'live', n; end if;

  d := public.agent_listing_stats_daily(today - 6, today, 'Asia/Dhaka');
  if jsonb_array_length(d) <> 7 or d -> 0 ->> 'date' <> (today - 6)::text or d -> 6 ->> 'date' <> today::text then
    raise exception 'TEST FAIL: daily stats are not one row per day: %', d;
  end if;
  if (d -> 6 ->> 'created')::int <> (s -> 'created' ->> 'today')::int or (d -> 6 ->> 'pending_now')::int < 1 then
    raise exception 'TEST FAIL: daily stats for today: %', d -> 6;
  end if;
  select count(*) into n from jsonb_array_elements(d) e
   where not (e ?& array['created', 'pending_now', 'approved', 'rejected', 'updated', 'deactivated', 'deleted', 'expired']);
  if n <> 0 then raise exception 'TEST FAIL: % daily rows miss a count key', n; end if;
  -- A far past range has every day, all zero.
  d := public.agent_listing_stats_daily('2001-01-01', '2001-01-03', 'UTC');
  if jsonb_array_length(d) <> 3 or (d -> 1 ->> 'created')::int <> 0 then raise exception 'TEST FAIL: empty days are not zero-filled: %', d; end if;

  h := public.agent_listing_stats_hourly(now() - interval '2 hours', now(), 'Asia/Dhaka');
  if jsonb_array_length(h) <> 3 or (h -> 2 ->> 'created')::int <> (s -> 'created' ->> 'this_hour')::int
     or h -> 2 ->> 'hour' <> to_char(date_trunc('hour', now() at time zone 'Asia/Dhaka'), 'YYYY-MM-DD"T"HH24:MI') then
    raise exception 'TEST FAIL: hourly stats: %', h;
  end if;
  -- 14 days is the widest range: 337 buckets, the hour holding each end included.
  if jsonb_array_length(public.agent_listing_stats_hourly(now() - interval '14 days', now(), 'Asia/Dhaka')) <> 337 then
    raise exception 'TEST FAIL: a 14 day hourly range is not 337 rows';
  end if;
end $$;
select case when to_regprocedure('public.agent_listing_stats_summary(text)') is null then 'SKIP T14.1' else 'PASS T14.1 listing stats: summary, zero-filled daily and hourly rows count the fixture listing' end;

-- T14.2 a status change and a soft delete move the counts; recent listings carry no private column
do $$
declare
  r jsonb; item jsonb; d jsonb; pid uuid := (select id from t_ids where k = 'prop');
  today date := (now() at time zone 'Asia/Dhaka')::date; q text; refused boolean;
begin
  if to_regprocedure('public.agent_listing_stats_summary(text)') is null then return; end if;
  r := public.agent_listing_recent(null, 100);
  select e into item from jsonb_array_elements(r) e where e ->> 'id' = pid::text;
  if item is null or item ->> 'status' <> 'pending' or (item ->> 'is_public')::boolean or item ->> 'area' <> 'Mirpur' or (item ->> 'rent_bdt')::int <> 12000 then
    raise exception 'TEST FAIL: recent listings miss the fixture listing: %', item;
  end if;
  if r::text like '%01711111111%' or item ? 'contact_number' or item ? 'user_id' or item ? 'internal_note' or item ? 'moderation_reason' or item ? 'sort_at' then
    raise exception 'TEST FAIL: recent listings leak a private column: %', item;
  end if;
  if jsonb_array_length(public.agent_listing_recent(null, 1)) <> 1 or jsonb_array_length(public.agent_listing_recent(now() + interval '1 hour', 20)) <> 0 then
    raise exception 'TEST FAIL: recent listings ignore limit or since';
  end if;

  d := public.agent_listing_stats_daily(today, today, 'Asia/Dhaka') -> 0;
  update public.properties set status = 'approved', reviewed_at = now() where id = pid;
  if (public.agent_listing_stats_daily(today, today, 'Asia/Dhaka') -> 0 ->> 'approved')::int <> (d ->> 'approved')::int + 1
     or (public.agent_listing_stats_daily(today, today, 'Asia/Dhaka') -> 0 ->> 'pending_now')::int <> (d ->> 'pending_now')::int - 1 then
    raise exception 'TEST FAIL: an approval did not move the daily counts';
  end if;
  if not (select (e ->> 'is_public')::boolean from jsonb_array_elements(public.agent_listing_recent(null, 100)) e where e ->> 'id' = pid::text) then
    raise exception 'TEST FAIL: an approved listing is not marked public';
  end if;
  update public.properties set deleted_at = now() where id = pid;
  if (public.agent_listing_stats_daily(today, today, 'Asia/Dhaka') -> 0 ->> 'deleted')::int <> (d ->> 'deleted')::int + 1
     or exists (select 1 from jsonb_array_elements(public.agent_listing_recent(null, 100)) e where e ->> 'id' = pid::text) then
    raise exception 'TEST FAIL: a soft delete did not move the counts or the listing is still listed';
  end if;
  update public.properties set status = 'pending', reviewed_at = null, deleted_at = null where id = pid;

  foreach q in array array[
    $q$select public.agent_listing_stats_summary('Mars/Olympus')$q$,
    $q$select public.agent_listing_stats_summary(null)$q$,
    $q$select public.agent_listing_stats_daily('2026-12-02', '2026-12-01', 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_daily('2025-01-01', '2026-12-01', 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_daily(null, '2026-12-01', 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_hourly(now(), now() - interval '1 hour', 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_hourly(now() - interval '15 days', now(), 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_recent(null, 0)$q$,
    $q$select public.agent_listing_recent(null, 101)$q$
  ] loop
    begin
      execute q;
      refused := false;
    exception when others then
      if sqlerrm not like 'ADMIN_VALIDATION%' then raise exception 'TEST FAIL: unexpected error "%" for %', sqlerrm, q; end if;
      refused := true;
    end;
    if not refused then raise exception 'TEST FAIL: invalid listing stats request accepted: %', q; end if;
  end loop;
end $$;
select case when to_regprocedure('public.agent_listing_stats_summary(text)') is null then 'SKIP T14.2' else 'PASS T14.2 listing stats follow approvals and deletes, hide private columns, refuse bad ranges' end;

-- T14.3 neither a signed-in customer nor a visitor can call the functions
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare q text; denied boolean;
begin
  if to_regprocedure('public.agent_listing_stats_summary(text)') is null then return; end if;
  foreach q in array array[
    $q$select public.agent_listing_stats_summary('Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_daily(current_date, current_date, 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_hourly(now(), now(), 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_recent(null, 5)$q$,
    $q$select * from public.ls_listing_events(now() - interval '1 day', now())$q$,
    $q$select public.ls_listing_counts(now() - interval '1 day', now())$q$
  ] loop
    begin
      execute q;
      denied := false;
    exception when insufficient_privilege then
      denied := true;
    end;
    if not denied then raise exception 'TEST FAIL: a customer was allowed to run: %', q; end if;
  end loop;
end $$;
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
declare q text; denied boolean;
begin
  if to_regprocedure('public.agent_listing_stats_summary(text)') is null then return; end if;
  foreach q in array array[
    $q$select public.agent_listing_stats_summary('Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_daily(current_date, current_date, 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_stats_hourly(now(), now(), 'Asia/Dhaka')$q$,
    $q$select public.agent_listing_recent(null, 5)$q$,
    $q$select * from public.ls_listing_events(now() - interval '1 day', now())$q$
  ] loop
    begin
      execute q;
      denied := false;
    exception when insufficient_privilege then
      denied := true;
    end;
    if not denied then raise exception 'TEST FAIL: a visitor was allowed to run: %', q; end if;
  end loop;
end $$;
set local role service_role;
do $$
begin
  if to_regprocedure('public.agent_listing_stats_summary(text)') is null then return; end if;
  if public.agent_listing_stats_summary('Asia/Dhaka') -> 'totals' is null or jsonb_typeof(public.agent_listing_recent(null, 5)) <> 'array' then
    raise exception 'TEST FAIL: the service role cannot read listing stats';
  end if;
end $$;
reset role;
select case when to_regprocedure('public.agent_listing_stats_summary(text)') is null then 'SKIP T14.3' else 'PASS T14.3 listing stats are closed to customers and visitors, open to the service role' end;

-- ---------------------------------------------------------------------------
-- T15. Order Stats API (20261208090000_order_stats_api.sql). Skipped until the migration is
--      applied or streamed with --dry-run-order-stats. One Order Home order is placed here and
--      walked through unpaid -> paid by link -> cancelled -> refunded -> archived; each step must
--      move today's counts by exactly one.
-- ---------------------------------------------------------------------------
do $$
declare
  b jsonb; r jsonb; s jsonb; item jsonb; oid uuid; cid uuid; pid uuid := '00000000-0000-4000-8000-0000000000f1'; n int; q text; refused boolean;
begin
  if to_regprocedure('public.agent_order_stats_summary(text)') is null then
    raise notice 'SKIP T15 order stats checks: 20261208090000_order_stats_api.sql not applied';
    return;
  end if;
  b := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if b ->> 'period' <> ((now() at time zone 'Asia/Dhaka')::date)::text or not (b ?& array['orders', 'paid', 'paid_verified', 'unpaid', 'cancelled', 'refunded', 'from_messenger', 'paid_amount_bdt', 'verified_amount_bdt', 'payments', 'payments_amount_bdt', 'period_start_utc']) then
    raise exception 'TEST FAIL: order stats day row: %', b;
  end if;

  -- 1. placed, not paid
  insert into public.orders (user_id, division, district, area, category, rooms, cost, status)
  values ((select id from t_ids where k = 'plain'), 'Dhaka', 'Dhaka', 'Mirpur', 'Family', 2, 500, 'pending_payment')
  returning id into oid;
  r := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if (r ->> 'orders')::int <> (b ->> 'orders')::int + 1 or (r ->> 'unpaid')::int <> (b ->> 'unpaid')::int + 1
     or (r ->> 'paid')::int <> (b ->> 'paid')::int or (r ->> 'payments')::int <> (b ->> 'payments')::int then
    raise exception 'TEST FAIL: a new unpaid order did not count as unpaid: % -> %', b, r;
  end if;

  -- 2. its payment link is paid
  select id into cid from public.customer_orders where legacy_order_id = oid;
  if cid is null then raise exception 'TEST FAIL: the test order was not mirrored to customer_orders'; end if;
  insert into public.payment_links (code, amount_bdt, purpose, customer_order_id, created_by_label)
  values ('RLSTESTAAA', 500, 'Order Home service fee', cid, 'rls-test');
  update public.payment_links set status = 'PAID', paid_at = now() where code = 'RLSTESTAAA';
  r := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if (r ->> 'paid')::int <> (b ->> 'paid')::int + 1 or (r ->> 'paid_verified')::int <> (b ->> 'paid_verified')::int + 1
     or (r ->> 'unpaid')::int <> (b ->> 'unpaid')::int or (r ->> 'payments')::int <> (b ->> 'payments')::int + 1
     or (r ->> 'payments_amount_bdt')::int <> (b ->> 'payments_amount_bdt')::int + 500
     or (r ->> 'verified_amount_bdt')::int <> (b ->> 'verified_amount_bdt')::int + 500 then
    raise exception 'TEST FAIL: a paid link did not count as a verified payment: % -> %', b, r;
  end if;

  select e into item from jsonb_array_elements(public.agent_order_recent(100)) e where e ->> 'id' = oid::text;
  if item is null or not (item ->> 'paid')::boolean or not (item ->> 'paid_verified')::boolean or item ->> 'source' <> 'website'
     or item ->> 'area' <> 'Mirpur' or (item ->> 'paid_amount_bdt')::int <> 500 or item ->> 'paid_at' is null then
    raise exception 'TEST FAIL: recent orders: %', item;
  end if;
  if item ? 'user_id' or item ? 'customer_name' or item ? 'customer_phone' or item ? 'additional_preferences' or item ? 'admin_note' or item ? 'sort_at' then
    raise exception 'TEST FAIL: recent orders leak a private column: %', item;
  end if;

  -- 3. the summary agrees with the series and with the table
  s := public.agent_order_stats_summary('Asia/Dhaka');
  if s -> 'today' <> r or (s -> 'this_month' ->> 'orders')::int < (r ->> 'orders')::int or (s -> 'this_week' ->> 'paid')::int < (r ->> 'paid')::int then
    raise exception 'TEST FAIL: order stats summary disagrees with the day row: %', s;
  end if;
  select count(*) into n from public.orders where archived_at is null;
  if (s -> 'totals' ->> 'orders')::int <> n
     or (s -> 'totals' ->> 'paid')::int + (s -> 'totals' ->> 'unpaid')::int > n
     or (s -> 'totals' ->> 'paid_verified')::int > (s -> 'totals' ->> 'paid')::int then
    raise exception 'TEST FAIL: order stats totals: % (orders in table: %)', s -> 'totals', n;
  end if;
  if jsonb_array_length(public.agent_order_stats_series('hour', 336, null, 'Asia/Dhaka')) <> 336
     or jsonb_array_length(public.agent_order_stats_series('week', 104, null, 'Asia/Dhaka')) <> 104
     or jsonb_array_length(public.agent_order_stats_series('month', 60, null, 'Asia/Dhaka')) <> 60
     or jsonb_array_length(public.agent_order_stats_series('day', 3, '2001-01-03', 'UTC')) <> 3
     or public.agent_order_stats_series('day', 3, '2001-01-03', 'UTC') -> 2 ->> 'period' <> '2001-01-03'
     or public.agent_order_stats_series('month', 1, null, 'Asia/Dhaka') -> 0 ->> 'period' <> to_char(now() at time zone 'Asia/Dhaka', 'YYYY-MM')
     or public.agent_order_stats_series('week', 1, null, 'Asia/Dhaka') -> 0 ->> 'period' <> to_char(date_trunc('week', now() at time zone 'Asia/Dhaka'), 'YYYY-MM-DD') then
    raise exception 'TEST FAIL: order stats series are not one zero-filled row per period';
  end if;

  -- 4. cancelled after paying: still paid, and cancelled
  update public.orders set status = 'cancelled' where id = oid;
  r := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if (r ->> 'cancelled')::int <> (b ->> 'cancelled')::int + 1 or (r ->> 'paid')::int <> (b ->> 'paid')::int + 1 or (r ->> 'unpaid')::int <> (b ->> 'unpaid')::int then
    raise exception 'TEST FAIL: a cancelled paid order: % -> %', b, r;
  end if;

  -- 5. the payment is refunded: no longer paid
  insert into public.payment_transactions (id, user_id, transaction_id, amount, status, credits_to_add, provider)
  values (pid, (select id from t_ids where k = 'plain'), 'RLS-TEST-ORDER-STATS', 500, 'refunded', 0, 'eps');
  update public.payment_links set paid_payment_id = pid where code = 'RLSTESTAAA';
  r := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if (r ->> 'paid')::int <> (b ->> 'paid')::int or (r ->> 'paid_verified')::int <> (b ->> 'paid_verified')::int
     or (r ->> 'refunded')::int <> (b ->> 'refunded')::int + 1 or (r ->> 'payments')::int <> (b ->> 'payments')::int
     or (r ->> 'orders')::int <> (b ->> 'orders')::int + 1 then
    raise exception 'TEST FAIL: a refunded order still counts as paid: % -> %', b, r;
  end if;

  -- 6. archived: gone from every count
  update public.orders set archived_at = now() where id = oid;
  r := public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka') -> 0;
  if r <> b or exists (select 1 from jsonb_array_elements(public.agent_order_recent(100)) e where e ->> 'id' = oid::text) then
    raise exception 'TEST FAIL: an archived order is still counted: % -> %', b, r;
  end if;

  foreach q in array array[
    $q$select public.agent_order_stats_summary('Mars/Olympus')$q$,
    $q$select public.agent_order_stats_series('year', 1, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series(null, 1, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('hour', 337, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('day', 367, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('week', 105, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('month', 61, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('month', 0, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('day', 1, null, 'Nowhere')$q$,
    $q$select public.agent_order_recent(0)$q$,
    $q$select public.agent_order_recent(101)$q$
  ] loop
    begin
      execute q;
      refused := false;
    exception when others then
      if sqlerrm not like 'ADMIN_VALIDATION%' then raise exception 'TEST FAIL: unexpected error "%" for %', sqlerrm, q; end if;
      refused := true;
    end;
    if not refused then raise exception 'TEST FAIL: invalid order stats request accepted: %', q; end if;
  end loop;
end $$;
select case when to_regprocedure('public.agent_order_stats_summary(text)') is null then 'SKIP T15.1' else 'PASS T15.1 order stats follow an order through unpaid, paid, cancelled, refunded and archived; periods are zero-filled' end;

-- T15.2 neither a signed-in customer nor a visitor can call the functions
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare q text; denied boolean;
begin
  if to_regprocedure('public.agent_order_stats_summary(text)') is null then return; end if;
  foreach q in array array[
    $q$select public.agent_order_stats_summary('Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_recent(5)$q$,
    $q$select * from public.os_order_facts()$q$
  ] loop
    begin
      execute q;
      denied := false;
    exception when insufficient_privilege then
      denied := true;
    end;
    if not denied then raise exception 'TEST FAIL: a customer was allowed to run: %', q; end if;
  end loop;
end $$;
set local role anon;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$
declare q text; denied boolean;
begin
  if to_regprocedure('public.agent_order_stats_summary(text)') is null then return; end if;
  foreach q in array array[
    $q$select public.agent_order_stats_summary('Asia/Dhaka')$q$,
    $q$select public.agent_order_stats_series('day', 1, null, 'Asia/Dhaka')$q$,
    $q$select public.agent_order_recent(5)$q$,
    $q$select * from public.os_order_facts()$q$
  ] loop
    begin
      execute q;
      denied := false;
    exception when insufficient_privilege then
      denied := true;
    end;
    if not denied then raise exception 'TEST FAIL: a visitor was allowed to run: %', q; end if;
  end loop;
end $$;
set local role service_role;
do $$
begin
  if to_regprocedure('public.agent_order_stats_summary(text)') is null then return; end if;
  if public.agent_order_stats_summary('Asia/Dhaka') -> 'totals' is null or jsonb_typeof(public.agent_order_recent(5)) <> 'array' then
    raise exception 'TEST FAIL: the service role cannot read order stats';
  end if;
end $$;
reset role;
select case when to_regprocedure('public.agent_order_stats_summary(text)') is null then 'SKIP T15.2' else 'PASS T15.2 order stats are closed to customers and visitors, open to the service role' end;

-- ---------------------------------------------------------------------------
-- T16. EPS payment for website orders (20261118100000_order_eps_payment.sql).
--      Skipped until the migration is applied.
-- ---------------------------------------------------------------------------
create temp table t_op (k text primary key, id uuid not null);
grant select, insert on t_op to public;

-- T16.1 price constant and grants
do $$
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  if public.order_home_pricing() <> '{"regular_bdt":1000,"discount_percent":50,"payable_bdt":500}'::jsonb then
    raise exception 'TEST FAIL: order_home_pricing: %', public.order_home_pricing();
  end if;
  if has_function_privilege('anon', 'public.mark_order_paid_from_gateway(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.mark_order_paid_from_gateway(uuid,uuid)', 'execute') then
    raise exception 'TEST FAIL: mark_order_paid_from_gateway is client-executable';
  end if;
end $$;
select case when to_regproc('public.mark_order_paid_from_gateway') is null then 'SKIP T16.1' else 'PASS T16.1 order price is 500 (1000 less 50%) and the paid-marker is server-only' end;

-- T16.2 a browser insert cannot choose its cost or status, and cannot mark itself paid
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare l uuid := gen_random_uuid(); o public.orders%rowtype;
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  insert into public.orders (id, user_id, division, district, area, category, rooms, max_budget, cost, status)
  values (l, (select id from t_ids where k = 'plain'), 'Dhaka', 'Dhaka', 'Banani', 'Family', 2, 18000, 1, 'confirmed');
  select * into o from public.orders where id = l;
  if o.cost <> 500 or o.status <> 'pending_payment' then
    raise exception 'TEST FAIL: tampered insert stored cost % status %', o.cost, o.status;
  end if;
  insert into t_op values ('order', l);
  begin
    perform public.mark_order_paid_from_gateway(gen_random_uuid());
    raise exception 'TEST FAIL: authenticated executed mark_order_paid_from_gateway';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.orders set status = 'pending' where id = l;
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.orders where id = l and status <> 'pending_payment') then
    raise exception 'TEST FAIL: a customer moved their own order out of pending_payment';
  end if;
end $$;
reset role;
select case when to_regproc('public.mark_order_paid_from_gateway') is null then 'SKIP T16.2' else 'PASS T16.2 browser inserts are forced to the offer price and pending_payment' end;

-- T16.2b a customer cannot forge a verified payment row or re-point a pending one
do $$
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  -- A genuine pending credit checkout, as the Edge Function creates it.
  insert into public.payment_transactions (id, user_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values ('00000000-0000-4000-8000-0000000000a2', (select id from t_ids where k = 'plain'), 'RLS-TEST-CHEAP-CHECKOUT', 100, 'pending', 10, 'eps', '176350000000099999');
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare f uuid := gen_random_uuid(); l uuid; r public.payment_transactions%rowtype;
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  select id into l from t_op where k = 'order';
  begin
    insert into public.payment_transactions (id, user_id, order_id, transaction_id, amount, status, credits_to_add, provider, reference)
    values (f, (select id from t_ids where k = 'plain'), l, 'RLS-TEST-FORGED', 500, 'awaiting_admin_approval', 9999, 'eps', '176350000000011111');
    select * into r from public.payment_transactions where id = f;
    if r.status <> 'pending' or r.order_id is not null or r.credits_to_add <> 0 or r.reference is not null then
      raise exception 'TEST FAIL: forged payment row kept its values: %', to_jsonb(r);
    end if;
  exception when insufficient_privilege then null;
  end;
  begin
    update public.payment_transactions set order_id = l, credits_to_add = 9999, amount = 1
    where id = '00000000-0000-4000-8000-0000000000a2';
  exception when insufficient_privilege then null;
  end;
  select * into r from public.payment_transactions where id = '00000000-0000-4000-8000-0000000000a2';
  if r.order_id is not null or r.credits_to_add <> 10 or r.amount <> 100 then
    raise exception 'TEST FAIL: a customer re-pointed their pending payment: %', to_jsonb(r);
  end if;
  update public.payment_transactions set status = 'cancelled' where id = '00000000-0000-4000-8000-0000000000a2';
  if (select status from public.payment_transactions where id = '00000000-0000-4000-8000-0000000000a2') <> 'cancelled' then
    raise exception 'TEST FAIL: a customer can no longer cancel their own pending payment';
  end if;
end $$;
reset role;
select case when to_regproc('public.mark_order_paid_from_gateway') is null then 'SKIP T16.2b' else 'PASS T16.2b customers cannot forge or re-point payment rows, and can still cancel a pending one' end;

-- T16.3 gateway success: payment credited, order pending, mirror verified, idempotent
do $$
declare l uuid; p uuid := gen_random_uuid(); r jsonb; e record; n int; c_before int; c_after int;
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  select id into l from t_op where k = 'order';
  if (select service_charge_bdt from public.customer_orders where legacy_order_id = l) <> 500 then
    raise exception 'TEST FAIL: mirrored order does not carry the 500 BDT charge';
  end if;
  select credits into c_before from public.users where id = (select id from t_ids where k = 'plain');
  insert into public.payment_transactions (id, user_id, order_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, (select id from t_ids where k = 'plain'), l, 'RLS-TEST-ORDER-PAY-1', 500, 'pending', 0, 'eps', '176350000000012345');
  perform pg_temp.co_expect(format('select public.mark_order_paid_from_gateway(%L)', p), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format('select public.mark_order_paid_from_gateway(%L)', (select id from t_ids where k = 'pay')), 'ADMIN_VALIDATION');
  update public.payment_transactions set status = 'awaiting_admin_approval' where id = p;

  -- The automatic path refuses a payment that does not cover the order, one
  -- that carries credits, and one that belongs to another user.
  update public.payment_transactions set amount = 100 where id = p;
  perform pg_temp.co_expect(format('select public.mark_order_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  update public.payment_transactions set amount = 500, credits_to_add = 5 where id = p;
  perform pg_temp.co_expect(format('select public.mark_order_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  update public.payment_transactions set credits_to_add = 0, user_id = (select id from t_ids where k = 'fin') where id = p;
  perform pg_temp.co_expect(format('select public.mark_order_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  update public.payment_transactions set user_id = (select id from t_ids where k = 'plain') where id = p;
  if (select status from public.orders where id = l) <> 'pending_payment' then
    raise exception 'TEST FAIL: a refused payment still moved the order';
  end if;

  r := public.mark_order_paid_from_gateway(p);
  if r ->> 'mirror' <> 'verified' or r ->> 'order_status' <> 'pending' or (r ->> 'already_paid')::boolean then
    raise exception 'TEST FAIL: mark paid result: %', r;
  end if;
  if (select status from public.payment_transactions where id = p) <> 'credited' then
    raise exception 'TEST FAIL: order payment is not credited';
  end if;
  select status, payment_status, payment_verification, amount_verified, payment_verified_at into e
  from public.customer_orders_enriched where legacy_order_id = l;
  if e.status <> 'PAYMENT_VERIFIED' or e.payment_status <> 'PAID' or e.payment_verification <> 'VERIFIED'
     or e.amount_verified <> 500 or e.payment_verified_at is null then
    raise exception 'TEST FAIL: mirrored order after payment: %', to_jsonb(e);
  end if;

  r := public.mark_order_paid_from_gateway(p);
  if not (r ->> 'already_paid')::boolean then raise exception 'TEST FAIL: second call was not a no-op: %', r; end if;
  select count(*) into n from public.customer_order_payment_claims c
    join public.customer_orders o on o.id = c.order_id where o.legacy_order_id = l;
  if n <> 1 then raise exception 'TEST FAIL: % claims after a repeated call, expected 1', n; end if;
  select credits into c_after from public.users where id = (select id from t_ids where k = 'plain');
  if c_after <> c_before then raise exception 'TEST FAIL: an order payment changed the credit balance'; end if;
end $$;
select case when to_regproc('public.mark_order_paid_from_gateway') is null then 'SKIP T16.3' else 'PASS T16.3 gateway payment marks the order paid once, verifies the mirror, grants no credits' end;

-- T16.4 a held order payment approved by finance takes the order path, not the credit path
do $$
declare l uuid := gen_random_uuid(); p uuid := gen_random_uuid();
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  insert into public.orders (id, user_id, division, district, area, category, rooms, max_budget, cost, status)
  values (l, (select id from t_ids where k = 'plain'), 'Dhaka', 'Dhaka', 'Dhanmondi', 'Family', 3, 30000, 500, 'pending_payment');
  insert into public.payment_transactions (id, user_id, order_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, (select id from t_ids where k = 'plain'), l, 'RLS-TEST-ORDER-PAY-2', 450, 'awaiting_admin_approval', 0, 'eps', '176350000000054321');
  insert into t_op values ('held_order', l), ('held_pay', p);
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
do $$
declare r jsonb;
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  r := public.admin_approve_payment((select id from t_op where k = 'held_pay'));
  if r -> 'row' ->> 'status' <> 'credited' or (r ->> 'credits_added')::int <> 0 then
    raise exception 'TEST FAIL: finance approval of an order payment: %', r;
  end if;
end $$;
reset role;
do $$
declare e record;
begin
  if to_regproc('public.mark_order_paid_from_gateway') is null then return; end if;
  if (select status from public.orders where id = (select id from t_op where k = 'held_order')) <> 'pending' then
    raise exception 'TEST FAIL: approved order payment did not move the order to pending';
  end if;
  -- 450 of 500: recorded and verified, but the order is not fully paid.
  select status, payment_status, amount_verified into e
  from public.customer_orders_enriched where legacy_order_id = (select id from t_op where k = 'held_order');
  if e.amount_verified <> 450 or e.payment_status <> 'PARTIAL_PAID' or e.status = 'PAYMENT_VERIFIED' then
    raise exception 'TEST FAIL: mirrored order after a short payment: %', to_jsonb(e);
  end if;
end $$;
select case when to_regproc('public.mark_order_paid_from_gateway') is null then 'SKIP T16.4' else 'PASS T16.4 admin approval of an order payment marks the order, adds no credits, keeps a short payment partial' end;

-- ---------------------------------------------------------------------------
-- T17. Payment links (20261119090000_payment_links.sql). Skipped until the
--      migration is applied. Admin functions are called as authenticated
--      users; the gateway marker is called as the table owner (what the Edge
--      Function does with the service role).
-- ---------------------------------------------------------------------------
create temp table t_pl (k text primary key, id uuid not null);
grant select, insert on t_pl to public;
reset role;

-- T17.1 grants: the paid-marker is server-only, clients cannot touch the table
do $$
begin
  if to_regclass('public.payment_links') is null then return; end if;
  if has_function_privilege('anon', 'public.mark_payment_link_paid_from_gateway(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.mark_payment_link_paid_from_gateway(uuid,uuid)', 'execute') then
    raise exception 'TEST FAIL: mark_payment_link_paid_from_gateway is client-executable';
  end if;
  if has_function_privilege('anon', 'public.admin_create_payment_link(integer,text,text,text,text,text,uuid)', 'execute') then
    raise exception 'TEST FAIL: admin_create_payment_link is executable by anon';
  end if;
  if has_table_privilege('anon', 'public.payment_links', 'select')
     or has_table_privilege('authenticated', 'public.payment_links', 'insert')
     or has_table_privilege('authenticated', 'public.payment_links', 'update')
     or has_table_privilege('authenticated', 'public.payment_links', 'delete') then
    raise exception 'TEST FAIL: payment_links is readable by anon or writable by clients';
  end if;
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.1' else 'PASS T17.1 payment links: server-only paid-marker, no client writes, no anon read' end;

-- T17.2 moderator (no payments.review) cannot create; plain user sees nothing
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'mod'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'mod'), true);
do $$
begin
  if to_regclass('public.payment_links') is null then return; end if;
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'Service charge')$q$, 'ADMIN_PERMISSION_DENIED');
  perform pg_temp.co_expect($q$select public.admin_payment_link_counts()$q$, 'ADMIN_PERMISSION_DENIED');
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.2' else 'PASS T17.2 a moderator cannot create or count payment links' end;

-- T17.3 finance creates links; validation; codes; counts
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
do $$
declare r jsonb; o jsonb; c jsonb;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(5, 'Too small')$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500001, 'Too large')$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'x')$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'Service charge', 'Rahim', '12345')$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'Service charge', 'Rahim', null, 'not-an-email')$q$, 'ADMIN_VALIDATION');
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'Service charge', null, null, null, null, gen_random_uuid())$q$, 'ADMIN_NOT_FOUND');

  r := public.admin_create_payment_link(1500, '  Advance for flat visit ', 'Rahim Uddin', '+8801712345678', 'Rahim@Example.com', 'call first');
  o := r -> 'row';
  if o ->> 'code' !~ '^[A-Z2-9]{10}$' or o ->> 'status' <> 'ACTIVE' or (o ->> 'amount_bdt')::int <> 1500
     or o ->> 'purpose' <> 'Advance for flat visit' or o ->> 'customer_phone' <> '01712345678'
     or o ->> 'customer_email' <> 'rahim@example.com' or o ->> 'created_by_label' <> 'RLS Fin'
     or (o ->> 'attempts')::int <> 0 or r ->> 'audit_id' is null then
    raise exception 'TEST FAIL: created payment link: %', r;
  end if;
  insert into t_pl values ('a', (o ->> 'id')::uuid);

  -- A link with no customer details, for the second-payment and cancel checks.
  r := public.admin_create_payment_link(300, 'Listing boost');
  if r -> 'row' ->> 'customer_name' is not null then raise exception 'TEST FAIL: empty name was stored: %', r; end if;
  insert into t_pl values ('b', (r -> 'row' ->> 'id')::uuid);
  r := public.admin_create_payment_link(400, 'Short payment check');
  insert into t_pl values ('held', (r -> 'row' ->> 'id')::uuid);

  c := public.admin_payment_link_counts();
  if (c ->> 'active')::int < 3 or (c ->> 'active_bdt')::int < 2200 then raise exception 'TEST FAIL: payment link counts: %', c; end if;
  if (select count(*) from public.payment_links_admin) < 3 then raise exception 'TEST FAIL: finance cannot read payment_links_admin'; end if;
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.3' else 'PASS T17.3 finance creates payment links; amounts, purpose, phone, email and order are validated' end;

-- T17.4 plain user: no rows, no create, and a browser insert cannot attach a payment to a link
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'plain'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'plain'), true);
do $$
declare f uuid := gen_random_uuid(); r public.payment_transactions%rowtype;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  if (select count(*) from public.payment_links) <> 0 or (select count(*) from public.payment_links_admin) <> 0 then
    raise exception 'TEST FAIL: a plain user can read payment links';
  end if;
  perform pg_temp.co_expect($q$select public.admin_create_payment_link(500, 'Service charge')$q$, 'ADMIN_PERMISSION_DENIED');
  begin
    update public.payment_links set status = 'PAID';
    raise exception 'TEST FAIL: a plain user could update payment_links';
  exception when insufficient_privilege then null;
  end;
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (f, (select id from t_ids where k = 'plain'), (select id from t_pl where k = 'a'), 'RLS-TEST-LINK-FORGED', 1500, 'awaiting_admin_approval', 0, 'eps', '176350000000022222');
  select * into r from public.payment_transactions where id = f;
  if r.payment_link_id is not null or r.status <> 'pending' or r.reference is not null then
    raise exception 'TEST FAIL: a browser insert attached itself to a payment link: %', to_jsonb(r);
  end if;
end $$;
reset role;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.4' else 'PASS T17.4 plain users see no payment links and cannot attach a payment row to one' end;

-- T17.5 gateway success: payment credited, link PAID once; short and second payments are not accepted
do $$
declare l uuid; p uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); r jsonb; e record; c_before int; c_after int;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  select id into l from t_pl where k = 'a';
  select coalesce(sum(credits), 0) into c_before from public.users;
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, null, l, 'RLS-TEST-LINK-PAY-1', 1500, 'pending', 0, 'eps', '176350000000033333');
  perform pg_temp.co_expect(format('select public.mark_payment_link_paid_from_gateway(%L)', p), 'ADMIN_INVALID_TRANSITION');
  perform pg_temp.co_expect(format('select public.mark_payment_link_paid_from_gateway(%L)', (select id from t_ids where k = 'pay')), 'ADMIN_VALIDATION');
  update public.payment_transactions set status = 'awaiting_admin_approval', amount = 1000 where id = p;
  perform pg_temp.co_expect(format('select public.mark_payment_link_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  update public.payment_transactions set amount = 1500, credits_to_add = 5 where id = p;
  perform pg_temp.co_expect(format('select public.mark_payment_link_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  update public.payment_transactions set credits_to_add = 0 where id = p;
  if (select status from public.payment_links where id = l) <> 'ACTIVE' then
    raise exception 'TEST FAIL: a refused payment still closed the link';
  end if;

  r := public.mark_payment_link_paid_from_gateway(p);
  if r ->> 'status' <> 'credited' or r ->> 'link_status' <> 'PAID' or (r ->> 'already_paid')::boolean or r ->> 'mirror' <> 'skipped' then
    raise exception 'TEST FAIL: mark link paid result: %', r;
  end if;
  select status, paid_at, paid_payment_id, paid_reference into e from public.payment_links_admin where id = l;
  if e.status <> 'PAID' or e.paid_at is null or e.paid_payment_id <> p or e.paid_reference <> '176350000000033333' then
    raise exception 'TEST FAIL: link after payment: %', to_jsonb(e);
  end if;
  if (select status from public.payment_transactions where id = p) <> 'credited' then
    raise exception 'TEST FAIL: link payment is not credited';
  end if;
  r := public.mark_payment_link_paid_from_gateway(p);
  if not (r ->> 'already_paid')::boolean then raise exception 'TEST FAIL: second call was not a no-op: %', r; end if;

  -- A second customer payment on the same link is held, not accepted.
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p2, null, l, 'RLS-TEST-LINK-PAY-2', 1500, 'awaiting_admin_approval', 0, 'eps', '176350000000044444');
  r := public.mark_payment_link_paid_from_gateway(p2);
  if r ->> 'held' <> 'link_already_paid' or r ->> 'status' <> 'awaiting_admin_approval' then
    raise exception 'TEST FAIL: second payment result: %', r;
  end if;
  if (select status from public.payment_transactions where id = p2) <> 'awaiting_admin_approval'
     or (select review_note from public.payment_transactions where id = p2) is null
     or (select paid_payment_id from public.payment_links where id = l) <> p then
    raise exception 'TEST FAIL: a second payment replaced the first or was accepted';
  end if;
  insert into t_pl values ('dup_pay', p2);
  select coalesce(sum(credits), 0) into c_after from public.users;
  if c_after <> c_before then raise exception 'TEST FAIL: a payment link payment changed a credit balance'; end if;
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.5' else 'PASS T17.5 gateway payment closes the link once; short and second payments are held; no credits move' end;

-- T17.6 finance: approving a held short payment takes the link path; a duplicate cannot be approved; cancel rules
do $$
declare p uuid := gen_random_uuid();
begin
  if to_regclass('public.payment_links') is null then return; end if;
  -- 350 of 400: the automatic path refuses it, so it waits for finance.
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, null, (select id from t_pl where k = 'held'), 'RLS-TEST-LINK-PAY-3', 350, 'awaiting_admin_approval', 0, 'eps', '176350000000055555');
  perform pg_temp.co_expect(format('select public.mark_payment_link_paid_from_gateway(%L)', p), 'ADMIN_VALIDATION');
  insert into t_pl values ('held_pay', p);
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
do $$
declare r jsonb;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  -- A link with a payment waiting for review cannot be cancelled from under it.
  perform pg_temp.co_expect(format('select public.admin_cancel_payment_link(%L, %L)', (select id from t_pl where k = 'held'), 'Customer changed plans'), 'ADMIN_CONFLICT');

  r := public.admin_approve_payment((select id from t_pl where k = 'held_pay'));
  if r -> 'row' ->> 'status' <> 'credited' or (r ->> 'credits_added')::int <> 0 then
    raise exception 'TEST FAIL: finance approval of a link payment: %', r;
  end if;
  if (select status from public.payment_links_admin where id = (select id from t_pl where k = 'held')) <> 'PAID' then
    raise exception 'TEST FAIL: approved link payment did not close the link';
  end if;

  -- The duplicate from T17.5 must not be approvable: its link is already paid.
  perform pg_temp.co_expect(format('select public.admin_approve_payment(%L)', (select id from t_pl where k = 'dup_pay')), 'ADMIN_CONFLICT');

  perform pg_temp.co_expect(format('select public.admin_cancel_payment_link(%L, %L)', (select id from t_pl where k = 'b'), '  '), 'ADMIN_VALIDATION');
  perform pg_temp.co_expect(format('select public.admin_cancel_payment_link(%L, %L)', (select id from t_pl where k = 'a'), 'Already paid'), 'ADMIN_INVALID_TRANSITION');
  r := public.admin_cancel_payment_link((select id from t_pl where k = 'b'), 'Customer changed plans');
  if r -> 'row' ->> 'status' <> 'CANCELLED' or r -> 'row' ->> 'cancel_reason' <> 'Customer changed plans' or r ->> 'audit_id' is null then
    raise exception 'TEST FAIL: cancel result: %', r;
  end if;
  perform pg_temp.co_expect(format('select public.admin_cancel_payment_link(%L, %L)', (select id from t_pl where k = 'b'), 'Again'), 'ADMIN_INVALID_TRANSITION');
end $$;
reset role;
do $$
declare p uuid := gen_random_uuid(); r jsonb; n int;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  -- Read as the table owner: RLS would hide ledger rows from the finance user.
  select count(*) into n from public.credit_transactions where reference_id = (select id from t_pl where k = 'held_pay');
  if n <> 0 then raise exception 'TEST FAIL: a link payment wrote a credit ledger row'; end if;
  -- The customer was already on the EPS page when the link was cancelled.
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, null, (select id from t_pl where k = 'b'), 'RLS-TEST-LINK-PAY-4', 300, 'awaiting_admin_approval', 0, 'eps', '176350000000066666');
  r := public.mark_payment_link_paid_from_gateway(p);
  if r ->> 'held' <> 'link_cancelled' or (select status from public.payment_links where id = (select id from t_pl where k = 'b')) <> 'CANCELLED' then
    raise exception 'TEST FAIL: payment on a cancelled link: %', r;
  end if;
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.6' else 'PASS T17.6 finance approval closes the link without credits; duplicates and cancelled links are held; cancel rules hold' end;

-- T17.7 a link attached to a Customer Order records and verifies the payment on that order
do $$
declare r jsonb;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  r := public.co_create_order('api_agent', null, 'agent-1',
    '{"type":"HOUSE_SEARCH","customer_name":"Link Customer","customer_phone":"01812345670","source":"messenger","area":"Banani"}', null, false);
  insert into t_pl values ('order', (r -> 'order' ->> 'id')::uuid);
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = 'fin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', (select id::text from t_ids where k = 'fin'), true);
do $$
declare r jsonb; o jsonb;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  r := public.admin_create_payment_link(500, 'Service charge for house search', null, null, null, null, (select id from t_pl where k = 'order'));
  o := r -> 'row';
  -- Name and phone are taken from the order when the admin leaves them empty.
  if o ->> 'customer_name' <> 'Link Customer' or o ->> 'customer_phone' <> '01812345670' or o ->> 'customer_order_id' is null then
    raise exception 'TEST FAIL: link attached to an order: %', r;
  end if;
  insert into t_pl values ('order_link', (o ->> 'id')::uuid);
end $$;
reset role;
do $$
declare p uuid := gen_random_uuid(); r jsonb; e record; n int;
begin
  if to_regclass('public.payment_links') is null then return; end if;
  insert into public.payment_transactions (id, user_id, payment_link_id, transaction_id, amount, status, credits_to_add, provider, reference)
  values (p, null, (select id from t_pl where k = 'order_link'), 'RLS-TEST-LINK-PAY-5', 500, 'awaiting_admin_approval', 0, 'eps', '176350000000077777');
  r := public.mark_payment_link_paid_from_gateway(p);
  if r ->> 'mirror' <> 'verified' or r ->> 'link_status' <> 'PAID' then raise exception 'TEST FAIL: order link paid result: %', r; end if;
  select status, payment_status, payment_verification, amount_verified, payment_verified_at into e
  from public.customer_orders_enriched where id = (select id from t_pl where k = 'order');
  if e.status <> 'PAYMENT_VERIFIED' or e.payment_status <> 'PAID' or e.payment_verification <> 'VERIFIED'
     or e.amount_verified <> 500 or e.payment_verified_at is null then
    raise exception 'TEST FAIL: customer order after a link payment: %', to_jsonb(e);
  end if;
  r := public.mark_payment_link_paid_from_gateway(p);
  select count(*) into n from public.customer_order_payment_claims where order_id = (select id from t_pl where k = 'order');
  if n <> 1 then raise exception 'TEST FAIL: % claims after a repeated call, expected 1', n; end if;
  if (select customer_order_no from public.payment_links_admin where id = (select id from t_pl where k = 'order_link')) is null then
    raise exception 'TEST FAIL: payment_links_admin does not show the order number';
  end if;
end $$;
select case when to_regclass('public.payment_links') is null then 'SKIP T17.7' else 'PASS T17.7 a link attached to a Customer Order verifies the payment on the order exactly once' end;

select 'RLS_TESTS_PASSED';
