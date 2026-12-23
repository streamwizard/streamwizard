-- Role changes made from the dashboard go through grant_user_role and
-- revoke_user_role, which take the acting admin; the role change event names
-- that admin (20270208120000). Both are service role only.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(23);

-- A is the acting admin, B the user whose role changes, C has no role.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5b100000-0000-4000-8000-0000000000a1', 'sw5b1-actor-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9511000001","nickname":"sw5b1_admin","avatar_url":"https://cdn.test/sw5b1-admin.png"}'),
  ('5b100000-0000-4000-8000-0000000000b1', 'sw5b1-actor-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9511000002","nickname":"sw5b1_user"}'),
  ('5b100000-0000-4000-8000-0000000000c1', 'sw5b1-actor-c@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9511000003","nickname":"sw5b1_other"}');
INSERT INTO public.user_roles (user_id, role) VALUES ('5b100000-0000-4000-8000-0000000000a1', 'admin');

-- Grants -------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.grant_user_role(uuid, text, uuid)', 'EXECUTE'), 'anon cannot grant roles');
SELECT ok(NOT has_function_privilege('authenticated', 'public.grant_user_role(uuid, text, uuid)', 'EXECUTE'), 'authenticated cannot grant roles');
SELECT ok(NOT has_function_privilege('anon', 'public.revoke_user_role(uuid, uuid)', 'EXECUTE'), 'anon cannot revoke roles');
SELECT ok(NOT has_function_privilege('authenticated', 'public.revoke_user_role(uuid, uuid)', 'EXECUTE'), 'authenticated cannot revoke roles');
SELECT ok(has_function_privilege('service_role', 'public.grant_user_role(uuid, text, uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.revoke_user_role(uuid, uuid)', 'EXECUTE'), 'the service role grants and revokes roles');

-- Even an admin with a strong session goes through the dashboard.
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5b100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}';
SELECT throws_ok($$SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'admin', '5b100000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'a signed-in admin cannot call grant_user_role');
RESET ROLE;

SELECT results_eq($$SELECT actor_user_id IS NULL, payload ? 'actor_twitch_username' FROM public.platform_events
  WHERE event_type = 'admin.role_granted' AND subject_user_id = '5b100000-0000-4000-8000-0000000000a1'$$,
  $$VALUES (true, false)$$, 'a role row written without the functions is logged without an actor');

-- As the service role, like the dashboard ------------------------------------------
SET LOCAL ROLE service_role;
CREATE TEMP TABLE granted ON COMMIT DROP AS
  SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'admin', '5b100000-0000-4000-8000-0000000000a1') AS id;

SELECT results_eq($$SELECT id FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000b1' AND role = 'admin'$$,
  $$SELECT id FROM granted$$, 'grant_user_role writes the role and returns its id');
SELECT results_eq($$SELECT actor_user_id::text, payload->>'role', payload->>'twitch_username',
    payload->>'actor_twitch_username', payload->>'actor_avatar_url'
  FROM public.platform_events
  WHERE event_type = 'admin.role_granted' AND subject_user_id = '5b100000-0000-4000-8000-0000000000b1'$$,
  $$VALUES ('5b100000-0000-4000-8000-0000000000a1', 'admin', 'sw5b1_user', 'sw5b1_admin', 'https://cdn.test/sw5b1-admin.png')$$,
  'the grant is logged with the admin who made it');

SELECT lives_ok($$SELECT public.revoke_user_role((SELECT id FROM granted), '5b100000-0000-4000-8000-0000000000a1')$$,
  'revoke_user_role runs for an admin');
SELECT is_empty($$SELECT 1 FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000b1'$$,
  'it removes the role');
SELECT results_eq($$SELECT actor_user_id::text, payload->>'role', payload->>'actor_twitch_username' FROM public.platform_events
  WHERE event_type = 'admin.role_revoked' AND subject_user_id = '5b100000-0000-4000-8000-0000000000b1'$$,
  $$VALUES ('5b100000-0000-4000-8000-0000000000a1', 'admin', 'sw5b1_admin')$$,
  'the revoke is logged with the admin who made it');

-- The actor belongs to that one write.
INSERT INTO public.user_roles (user_id, role) VALUES ('5b100000-0000-4000-8000-0000000000c1', 'smp_admin');
SELECT results_eq($$SELECT actor_user_id IS NULL, payload ? 'actor_twitch_username' FROM public.platform_events
  WHERE event_type = 'admin.role_granted' AND subject_user_id = '5b100000-0000-4000-8000-0000000000c1'$$,
  $$VALUES (true, false)$$, 'a later write in the same transaction is not logged under that admin');

-- Refused actors -------------------------------------------------------------------
-- C holds smp_admin now, which is not the admin role.
SELECT throws_ok($$SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'admin', '5b100000-0000-4000-8000-0000000000c1')$$,
  '42501', NULL, 'an actor without the admin role cannot grant');
SELECT throws_ok($$SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'admin', NULL)$$,
  '42501', NULL, 'a grant needs an actor');
SELECT is_empty($$SELECT 1 FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000b1'$$,
  'a refused grant writes no role');
SELECT throws_ok($$SELECT public.revoke_user_role((SELECT id FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000a1'),
    '5b100000-0000-4000-8000-0000000000c1')$$,
  '42501', NULL, 'an actor without the admin role cannot revoke');
SELECT throws_ok($$SELECT public.revoke_user_role((SELECT id FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000a1'), NULL)$$,
  '42501', NULL, 'a revoke needs an actor');
SELECT isnt_empty($$SELECT 1 FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000a1' AND role = 'admin'$$,
  'a refused revoke leaves the role');
SELECT throws_ok($$SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'superuser', '5b100000-0000-4000-8000-0000000000a1')$$,
  '23514', NULL, 'only known role names are granted');
DELETE FROM public.user_roles WHERE user_id = '5b100000-0000-4000-8000-0000000000c1';
SELECT results_eq($$SELECT actor_user_id IS NULL FROM public.platform_events
  WHERE event_type = 'admin.role_revoked' AND subject_user_id = '5b100000-0000-4000-8000-0000000000c1'$$,
  ARRAY[true], 'a write after a grant that failed is not logged under that admin either');

-- Roles that are not staff roles are not logged, with or without an actor.
SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'default_user', '5b100000-0000-4000-8000-0000000000a1');
SELECT is((SELECT count(*)::int FROM public.platform_events
  WHERE event_type = 'admin.role_granted' AND subject_user_id = '5b100000-0000-4000-8000-0000000000b1'), 1,
  'a role that is not a staff role is not logged');

-- Account deletion still removes roles without logging a revoke --------------------
SELECT public.grant_user_role('5b100000-0000-4000-8000-0000000000b1', 'smp_admin', '5b100000-0000-4000-8000-0000000000a1');
SELECT public.delete_user_data('9511000002', 'admin', '5b100000-0000-4000-8000-0000000000a1');
SELECT is((SELECT count(*)::int FROM public.platform_events
  WHERE event_type = 'admin.role_revoked' AND subject_user_id = '5b100000-0000-4000-8000-0000000000b1'), 1,
  'roles removed with the account do not log a revoke');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
