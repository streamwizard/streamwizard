-- Rows owned through user_id (integrations_discord, user_assets,
-- user_storage_usage, user_roles, user_states, user_state_definitions): the
-- owner reads and writes their own rows, nobody else's. The policies read the
-- caller's id once per statement (20270114100100) and each role has one
-- policy per action (20270114100200).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(53);

-- A and B are ordinary users (B also holds the admin role); S is an smp_admin.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51400000-0000-4000-8000-0000000002a1', 'sw514-owner-a@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000002b1', 'sw514-owner-b@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000002c1', 'sw514-owner-s@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES
  ('51400000-0000-4000-8000-0000000002a1'),
  ('51400000-0000-4000-8000-0000000002b1')
  ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username) VALUES
  ('51400000-0000-4000-8000-0000000002a1', '951400000000000a1', 'sw514-a'),
  ('51400000-0000-4000-8000-0000000002b1', '951400000000000b1', 'sw514-b');
INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status) VALUES
  ('51400000-0000-4000-8000-0000000002a2', '51400000-0000-4000-8000-0000000002a1', 'assets/sw514/a/one.png', 'one.png', 'image/png', 600, 'image', 'ready'),
  ('51400000-0000-4000-8000-0000000002b2', '51400000-0000-4000-8000-0000000002b1', 'assets/sw514/b/one.png', 'one.png', 'image/png', 900, 'image', 'ready');
INSERT INTO public.user_roles (user_id, role) VALUES
  ('51400000-0000-4000-8000-0000000002b1', 'admin'),
  ('51400000-0000-4000-8000-0000000002c1', 'smp_admin');
INSERT INTO public.user_states (user_id, key, value) VALUES
  ('51400000-0000-4000-8000-0000000002a1', 'sys.stream_id', '"stream-1"'),
  ('51400000-0000-4000-8000-0000000002a1', 'deaths', '3'),
  ('51400000-0000-4000-8000-0000000002a1', 'laps', '1'),
  ('51400000-0000-4000-8000-0000000002b1', 'wins', '7');
INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES
  ('51400000-0000-4000-8000-0000000002a1', 'deaths', 'stream'),
  ('51400000-0000-4000-8000-0000000002b1', 'wins', 'daily');

-- How the policies are written ---------------------------------------------------
SELECT is_empty(
  $$SELECT tablename || ': ' || policyname FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('integrations_discord', 'user_assets', 'user_storage_usage', 'user_roles', 'user_states', 'user_state_definitions')
      AND regexp_replace(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
            '\( SELECT auth\.uid\(\) AS uid\)', '', 'g') ~ 'auth\.uid\(\)'$$,
  'every policy on these tables reads the caller''s id once per statement');
SELECT is_empty(
  $$SELECT tablename || ' ' || action || ' for ' || role || ': ' || count(*) FROM (
      SELECT tablename, unnest(roles) AS role,
             unnest(CASE WHEN cmd = 'ALL' THEN ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] ELSE ARRAY[cmd] END) AS action
      FROM pg_policies
      WHERE schemaname = 'public' AND permissive = 'PERMISSIVE'
        AND tablename IN ('integrations_discord', 'user_assets', 'user_storage_usage', 'user_roles', 'user_states', 'user_state_definitions')
    ) p GROUP BY tablename, role, action HAVING count(*) > 1$$,
  'each role has one permissive policy per action on these tables');

-- User A -------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000002a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT discord_username FROM public.integrations_discord',
  ARRAY['sw514-a'], 'a user reads their own Discord link only');
SELECT throws_ok($$UPDATE public.integrations_discord SET discord_username = 'x'$$,
  '42501', NULL, 'a user cannot edit a Discord link directly');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.integrations_discord WHERE user_id = '51400000-0000-4000-8000-0000000002b1' RETURNING 1) SELECT * FROM d$$,
  'a user cannot remove another user''s Discord link');
SELECT results_eq('SELECT id FROM public.user_assets',
  ARRAY['51400000-0000-4000-8000-0000000002a2'::uuid], 'a user reads their own assets only');
SELECT results_eq('SELECT used_bytes FROM public.user_storage_usage',
  ARRAY[600::bigint], 'a user reads their own storage usage only');
SELECT is_empty('SELECT 1 FROM public.user_roles', 'a user without a role reads no role rows');

SELECT results_eq('SELECT key FROM public.user_states ORDER BY key',
  ARRAY['deaths', 'laps', 'sys.stream_id'], 'a user reads all their state keys, system keys included');
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002a1', 'distance', '0')$$,
  'a user adds a key');
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002a1', 'distance', '5')
    ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value$$,
  'a user upserts a key they already have');
SELECT results_eq(
  $$WITH u AS (UPDATE public.user_states SET value = '4' WHERE key = 'deaths' RETURNING value::text) SELECT * FROM u$$,
  ARRAY['4'], 'a user changes their own key');
SELECT results_eq(
  $$WITH d AS (DELETE FROM public.user_states WHERE key = 'laps' RETURNING key) SELECT * FROM d$$,
  ARRAY['laps'], 'a user deletes their own key');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002a1', 'sys.stream_ended_at', '"x"')$$,
  '42501', NULL, 'a user cannot create a sys.* key');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002a1', 'sys.stream_id', '"forged"')
    ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value$$,
  '42501', NULL, 'a user cannot upsert over a sys.* key');
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_states SET value = '"forged"' WHERE key = 'sys.stream_id' RETURNING 1) SELECT * FROM u$$,
  'a user cannot overwrite a sys.* key');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.user_states WHERE key = 'sys.stream_id' RETURNING 1) SELECT * FROM d$$,
  'a user cannot delete a sys.* key');
SELECT throws_ok($$UPDATE public.user_states SET key = 'sys.stream_id_2' WHERE key = 'deaths'$$,
  '42501', NULL, 'a user cannot rename a key into the sys.* namespace');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002b1', 'planted', '0')$$,
  '42501', NULL, 'a user cannot add a key for another user');
SELECT throws_ok(
  $$UPDATE public.user_states SET user_id = '51400000-0000-4000-8000-0000000002b1' WHERE key = 'deaths'$$,
  '42501', NULL, 'a user cannot hand a key to another user');
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_states SET value = '0' WHERE user_id = '51400000-0000-4000-8000-0000000002b1' RETURNING 1) SELECT * FROM u$$,
  'a user cannot change another user''s state');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.user_states WHERE user_id = '51400000-0000-4000-8000-0000000002b1' RETURNING 1) SELECT * FROM d$$,
  'a user cannot delete another user''s state');

SELECT results_eq('SELECT key FROM public.user_state_definitions',
  ARRAY['deaths'], 'a user reads their own state definitions only');
SELECT lives_ok(
  $$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('51400000-0000-4000-8000-0000000002a1', 'distance', 'daily')$$,
  'a user adds a state definition');
SELECT results_eq(
  $$WITH u AS (UPDATE public.user_state_definitions SET reset_policy = 'never' WHERE key = 'deaths' RETURNING reset_policy) SELECT * FROM u$$,
  ARRAY['never'], 'a user changes their own state definition');
SELECT results_eq(
  $$WITH d AS (DELETE FROM public.user_state_definitions WHERE key = 'distance' RETURNING key) SELECT * FROM d$$,
  ARRAY['distance'], 'a user deletes their own state definition');
SELECT throws_ok(
  $$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('51400000-0000-4000-8000-0000000002b1', 'planted', 'stream')$$,
  '42501', NULL, 'a user cannot add a state definition for another user');
SELECT throws_ok(
  $$UPDATE public.user_state_definitions SET user_id = '51400000-0000-4000-8000-0000000002b1' WHERE key = 'deaths'$$,
  '42501', NULL, 'a user cannot hand a state definition to another user');
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_state_definitions SET reset_policy = 'never' WHERE user_id = '51400000-0000-4000-8000-0000000002b1' RETURNING 1) SELECT * FROM u$$,
  'a user cannot change another user''s state definition');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.user_state_definitions WHERE user_id = '51400000-0000-4000-8000-0000000002b1' RETURNING 1) SELECT * FROM d$$,
  'a user cannot delete another user''s state definition');

SELECT results_eq(
  $$WITH d AS (DELETE FROM public.integrations_discord WHERE user_id = '51400000-0000-4000-8000-0000000002a1' RETURNING discord_username) SELECT * FROM d$$,
  ARRAY['sw514-a'], 'a user removes their own Discord link');

-- User B, who holds the admin role -----------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000002b1","role":"authenticated","aal":"aal2"}';

SELECT results_eq('SELECT discord_username FROM public.integrations_discord',
  ARRAY['sw514-b'], 'another user reads only their own Discord link');
SELECT results_eq('SELECT id FROM public.user_assets',
  ARRAY['51400000-0000-4000-8000-0000000002b2'::uuid], 'another user reads only their own assets');
SELECT results_eq('SELECT used_bytes FROM public.user_storage_usage',
  ARRAY[900::bigint], 'another user reads only their own storage usage');
SELECT results_eq('SELECT key FROM public.user_states',
  ARRAY['wins'], 'another user reads only their own state');
SELECT results_eq('SELECT key FROM public.user_state_definitions',
  ARRAY['wins'], 'another user reads only their own state definitions');
SELECT results_eq('SELECT role FROM public.user_roles',
  ARRAY['admin'], 'a user with a role reads their own role row, not other users''');

-- The smp_admin ------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000002c1","role":"authenticated","aal":"aal1"}';
SELECT results_eq('SELECT role FROM public.user_roles',
  ARRAY['smp_admin'], 'an smp_admin without a strong session reads only their own role row');

SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000002c1","role":"authenticated","aal":"aal2"}';
SELECT results_eq(
  $$SELECT role FROM public.user_roles
    WHERE user_id IN ('51400000-0000-4000-8000-0000000002b1', '51400000-0000-4000-8000-0000000002c1') ORDER BY role$$,
  ARRAY['admin', 'smp_admin'], 'an smp_admin with a strong session reads every role row');
SELECT is_empty('SELECT 1 FROM public.user_states', 'an smp_admin reads no other user''s state');
SELECT is_empty('SELECT 1 FROM public.user_assets', 'an smp_admin reads no other user''s assets');
SELECT throws_ok(
  $$INSERT INTO public.user_roles (user_id, role) VALUES ('51400000-0000-4000-8000-0000000002a1', 'admin')$$,
  '42501', NULL, 'an smp_admin cannot grant roles through the API');
RESET ROLE;

-- Visitors -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.' || t, '42501', NULL, 'anon reads no ' || t)
  FROM unnest(ARRAY['integrations_discord', 'user_assets', 'user_storage_usage', 'user_roles', 'user_states', 'user_state_definitions']) AS t;
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('51400000-0000-4000-8000-0000000002a1', 'planted', '0')$$,
  '42501', NULL, 'anon cannot write state');
SELECT throws_ok(
  $$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('51400000-0000-4000-8000-0000000002a1', 'planted', 'stream')$$,
  '42501', NULL, 'anon cannot write state definitions');
SELECT throws_ok($$DELETE FROM public.integrations_discord$$,
  '42501', NULL, 'anon cannot remove Discord links');
RESET ROLE;

-- The service role ---------------------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT results_eq(
  $$SELECT count(*)::int FROM public.user_states WHERE user_id IN ('51400000-0000-4000-8000-0000000002a1', '51400000-0000-4000-8000-0000000002b1')$$,
  ARRAY[4], 'the service role reads every user''s state');
SELECT lives_ok(
  $$UPDATE public.user_states SET value = '"stream-2"' WHERE user_id = '51400000-0000-4000-8000-0000000002a1' AND key = 'sys.stream_id'$$,
  'the service role writes sys.* keys');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
