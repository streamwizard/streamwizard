-- OBS plugin instances and sessions (20270227100200, 20270227100500): service role only, one
-- open session per instance, renewal, a revoked instance or a changed token
-- or owner revokes the instance's open sessions, revoked stays revoked, a
-- cloud instance has its OBS instance's owner, the purge of old sessions
-- (20270227100400), and what goes with a deleted account.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(71);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e219000-0000-4000-8000-0000000000a1', 'plugin-sessions-a@test.local', '{"provider":"email"}', '{}'),
  ('5e219000-0000-4000-8000-0000000000b1', 'plugin-sessions-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES
  ('5e219000-0000-4000-8000-0000000000c1', 'plugin-sessions-node', 4);
INSERT INTO public.obs_instances (id, user_id, node_id, container_name, resolution, vram_allocated_mb, memory_mb, cpu_quota, shm_size) VALUES
  ('5e219000-0000-4000-8000-0000000000c2', '5e219000-0000-4000-8000-0000000000a1', '5e219000-0000-4000-8000-0000000000c1', 'plugin-sessions-a', '1080p', 512, 2048, 2, '1g'),
  ('5e219000-0000-4000-8000-0000000000c3', '5e219000-0000-4000-8000-0000000000b1', '5e219000-0000-4000-8000-0000000000c1', 'plugin-sessions-b', '1080p', 512, 2048, 2, '1g');
-- d1: A's home OBS. d2: B's home OBS. d3: A's cloud OBS. d4: A's, revoked.
INSERT INTO public.obs_plugin_instances (id, user_id, kind, name, obs_instance_id, token_hash, revoked_at) VALUES
  ('5e219000-0000-4000-8000-0000000000d1', '5e219000-0000-4000-8000-0000000000a1', 'home', 'PC of A', NULL, repeat('a', 64), NULL),
  ('5e219000-0000-4000-8000-0000000000d2', '5e219000-0000-4000-8000-0000000000b1', 'home', 'PC of B', NULL, repeat('b', 64), NULL),
  ('5e219000-0000-4000-8000-0000000000d3', '5e219000-0000-4000-8000-0000000000a1', 'cloud', 'Cloud OBS', '5e219000-0000-4000-8000-0000000000c2', repeat('c', 64), NULL),
  ('5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'home', 'Old PC', NULL, repeat('d', 64), now());

CREATE FUNCTION pg_temp.open_session(p_instance uuid, p_hash text, p_wire text, p_lifetime_s integer DEFAULT 86400)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_plugin_session(
    p_instance, p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, '10.0.0.1', p_lifetime_s) s
$$;
CREATE FUNCTION pg_temp.renew(p_wire text, p_instance uuid, p_lifetime_s integer)
RETURNS SETOF timestamptz LANGUAGE sql AS $$
  SELECT s.expires_at FROM public.renew_plugin_session(p_wire, p_instance, p_lifetime_s) s
$$;
-- This test's sessions only: the database it runs in may hold others.
CREATE FUNCTION pg_temp.open_wire_ids() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT wire_id FROM public.plugin_sessions
  WHERE revoked_at IS NULL AND ended_at IS NULL AND instance_id::text LIKE '5e219000-%'
  ORDER BY wire_id
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_session(uuid, text, text, integer), pg_temp.renew(text, uuid, integer),
  pg_temp.open_wire_ids() TO service_role;

-- Clients get nothing ----------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.obs_plugin_instances', '42501', NULL, 'anon cannot read plugin instances');
SELECT throws_ok('SELECT 1 FROM public.plugin_sessions', '42501', NULL, 'anon cannot read plugin sessions');
SELECT throws_ok(
  $$SELECT public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d1')$$,
  '42501', NULL, 'anon cannot revoke an instance');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5e219000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok('SELECT 1 FROM public.obs_plugin_instances', '42501', NULL, 'the owner cannot read plugin instances directly');
SELECT throws_ok('SELECT 1 FROM public.plugin_sessions', '42501', NULL, 'the owner cannot read plugin sessions directly');
SELECT throws_ok(
  $$SELECT * FROM public.create_plugin_session('5e219000-0000-4000-8000-0000000000d1', repeat('a', 64),
    '00000000000000a1', 'ct', 'iv', 'tag', 1::smallint, NULL, 3600)$$,
  '42501', NULL, 'a signed-in user cannot open a session through the function');
SELECT throws_ok(
  $$SELECT * FROM public.renew_plugin_session('00000000000000a1', '5e219000-0000-4000-8000-0000000000d1', 3600)$$,
  '42501', NULL, 'a signed-in user cannot renew through the function');
SELECT throws_ok(
  $$SELECT public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d1', '5e219000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'a signed-in user cannot revoke through the function');
RESET ROLE;

-- The service role opens sessions ---------------------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d1', repeat('a', 64), '00000000000000a1', 600)$$,
  ARRAY['00000000000000a1'], 'the service role opens a session');
SELECT ok(
  (SELECT expires_at = created_at + interval '600 seconds' FROM public.plugin_sessions WHERE wire_id = '00000000000000a1'),
  'the session expires one lifetime after it was created');
SELECT is(
  (SELECT user_id FROM public.plugin_sessions WHERE wire_id = '00000000000000a1'),
  '5e219000-0000-4000-8000-0000000000a1'::uuid, 'the session belongs to the instance''s owner');
SELECT ok(
  (SELECT last_used_at = now() AND last_ip = '10.0.0.1' FROM public.obs_plugin_instances WHERE id = '5e219000-0000-4000-8000-0000000000d1'),
  'opening a session notes the use and the address on the instance');
SELECT results_eq($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '00000000000000b1')$$,
  ARRAY['00000000000000b1'], 'another instance gets its own session');
SELECT ok(
  (SELECT expires_at = created_at + interval '24 hours' FROM public.plugin_sessions WHERE wire_id = '00000000000000b1'),
  'without a lifetime a session lasts 24 hours');

SELECT results_eq($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d1', repeat('a', 64), '00000000000000a2')$$,
  ARRAY['00000000000000a2'], 'a new session for the same instance opens');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000b1'],
  'the new session revoked the instance''s previous one, not the other instance''s');

SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d1', repeat('b', 64), '00000000000000a3')$$,
  'no session when the token hash is not the instance''s');
SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d4', repeat('d', 64), '00000000000000a3')$$,
  'no session for a revoked instance');
SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000ff', repeat('a', 64), '00000000000000a3')$$,
  'no session for an unknown instance');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000b1'],
  'a refused open revokes nothing');

SELECT throws_ok($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '0000000000000000')$$,
  '23514', NULL, 'the all-zero wire id is refused');
SELECT throws_ok($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '00000000000000B2')$$,
  '23514', NULL, 'an upper-case wire id is refused');
SELECT throws_ok($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '00000000000000a2')$$,
  '23505', NULL, 'wire ids are unique');
SELECT throws_ok($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '00000000000000b2', 59)$$,
  '22023', NULL, 'a lifetime under 60 seconds is refused');
SELECT throws_ok($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d2', repeat('b', 64), '00000000000000b2', 86401)$$,
  '22023', NULL, 'a lifetime over 24 hours is refused');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000b1'],
  'a failed open revokes nothing');

-- Renew ---------------------------------------------------------------------------
SELECT results_eq($$SELECT pg_temp.renew('00000000000000a2', '5e219000-0000-4000-8000-0000000000d1', 3600)$$,
  $$VALUES (now() + interval '3600 seconds')$$, 'the instance renews its session: expires_at is now plus the lifetime');
SELECT ok(
  (SELECT expires_at = now() + interval '3600 seconds' FROM public.plugin_sessions WHERE wire_id = '00000000000000a2'),
  'the renewal is stored');
SELECT is_empty($$SELECT pg_temp.renew('00000000000000a2', '5e219000-0000-4000-8000-0000000000d2', 3600)$$,
  'another instance cannot renew the session');
SELECT is_empty($$SELECT pg_temp.renew('00000000000000ff', '5e219000-0000-4000-8000-0000000000d1', 3600)$$,
  'an unknown session renews nothing');
SELECT is_empty($$SELECT pg_temp.renew('00000000000000a1', '5e219000-0000-4000-8000-0000000000d1', 3600)$$,
  'a revoked session is not renewed');
SELECT throws_ok($$SELECT pg_temp.renew('00000000000000a2', '5e219000-0000-4000-8000-0000000000d1', 86401)$$,
  '22023', NULL, 'a renewal over 24 hours is refused');
RESET ROLE;

-- Sessions that may not be renewed (set up as postgres)
INSERT INTO public.plugin_sessions (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_at, expires_at, ended_at)
VALUES
  ('00000000000000e1', '5e219000-0000-4000-8000-0000000000d3', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1,
   now(), now() + interval '1 hour', now()),
  ('00000000000000e2', '5e219000-0000-4000-8000-0000000000d3', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1,
   now() - interval '2 days', now() - interval '1 day', NULL);

SET LOCAL ROLE service_role;
SELECT is_empty($$SELECT pg_temp.renew('00000000000000e1', '5e219000-0000-4000-8000-0000000000d3', 3600)$$,
  'an ended session is not renewed');
SELECT is_empty($$SELECT pg_temp.renew('00000000000000e2', '5e219000-0000-4000-8000-0000000000d3', 3600)$$,
  'an expired session is not renewed');

-- Revoke an instance ---------------------------------------------------------------
SELECT is(public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d1', '5e219000-0000-4000-8000-0000000000b1'),
  false, 'another user cannot revoke the instance');
SELECT is(public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000ff'),
  false, 'an unknown instance revokes nothing');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000b1', '00000000000000e2'],
  'a refused revoke changes nothing');
SELECT is(public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d1', '5e219000-0000-4000-8000-0000000000a1'),
  true, 'the owner revokes the instance');
SELECT ok(
  (SELECT revoked_at IS NOT NULL FROM public.obs_plugin_instances WHERE id = '5e219000-0000-4000-8000-0000000000d1'),
  'the instance is revoked');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000b1', '00000000000000e2'],
  'revoking an instance revokes its open session, not the other instances''');
SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d1', repeat('a', 64), '00000000000000a4')$$,
  'a revoked instance opens no new session');
SELECT is(public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d1'),
  true, 'revoking again is fine');
RESET ROLE;

-- An instance that is revoked without its session being revoked (the trigger
-- would revoke it; this checks renew's own instance check).
ALTER TABLE public.obs_plugin_instances DISABLE TRIGGER obs_plugin_instances_revoke_plugin_sessions;
UPDATE public.obs_plugin_instances SET revoked_at = now() WHERE id = '5e219000-0000-4000-8000-0000000000d2';
ALTER TABLE public.obs_plugin_instances ENABLE TRIGGER obs_plugin_instances_revoke_plugin_sessions;

SET LOCAL ROLE service_role;
SELECT is_empty($$SELECT pg_temp.renew('00000000000000b1', '5e219000-0000-4000-8000-0000000000d2', 3600)$$,
  'a session of a revoked instance is not renewed');
SELECT is(public.revoke_obs_plugin_instance('5e219000-0000-4000-8000-0000000000d2'),
  true, 'revoking an instance that was revoked before still answers true');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000e2'],
  'and revokes a session that was left open');

-- Instance changes revoke open sessions (the trigger) ------------------------------
SELECT results_eq($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d3', repeat('c', 64), '00000000000000c1')$$,
  ARRAY['00000000000000c1'], 'the cloud instance opens a session');
UPDATE public.obs_plugin_instances SET name = 'Renamed' WHERE id = '5e219000-0000-4000-8000-0000000000d3';
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000c1'],
  'renaming an instance keeps its session');
UPDATE public.obs_plugin_instances SET token_hash = repeat('e', 64) WHERE id = '5e219000-0000-4000-8000-0000000000d3';
SELECT is_empty('SELECT pg_temp.open_wire_ids()', 'a new token revokes the instance''s open session');
SELECT results_eq($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d3', repeat('e', 64), '00000000000000c2')$$,
  ARRAY['00000000000000c2'], 'the new token opens a session');

-- Revoked is for good -----------------------------------------------------------------
SELECT throws_ok(
  $$UPDATE public.obs_plugin_instances SET revoked_at = NULL WHERE id = '5e219000-0000-4000-8000-0000000000d1'$$,
  '23514', NULL, 'a revoked instance cannot be un-revoked');
SELECT throws_ok(
  $$UPDATE public.obs_plugin_instances SET revoked_at = now() + interval '1 hour' WHERE id = '5e219000-0000-4000-8000-0000000000d1'$$,
  '23514', NULL, 'the time an instance was revoked cannot be moved');
SELECT lives_ok(
  $$UPDATE public.obs_plugin_instances SET name = 'Old PC, renamed' WHERE id = '5e219000-0000-4000-8000-0000000000d1'$$,
  'a revoked instance can still be renamed');
SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d1', repeat('a', 64), '00000000000000a5')$$,
  'and it still opens no session');

-- A cloud instance has its OBS instance's owner -------------------------------------
SELECT throws_ok(
  $$UPDATE public.obs_plugin_instances SET user_id = '5e219000-0000-4000-8000-0000000000b1' WHERE id = '5e219000-0000-4000-8000-0000000000d3'$$,
  '23503', NULL, 'a cloud instance cannot get another owner than its OBS instance');
RESET ROLE;
-- When the OBS instance changes hands, the plugin instance follows. Its token
-- was given to the old owner, so that is over (20270227100500), and so is its
-- open session. A new token after this: cloud_plugin_tokens.test.sql.
UPDATE public.obs_instances SET user_id = '5e219000-0000-4000-8000-0000000000b1' WHERE id = '5e219000-0000-4000-8000-0000000000c2';
SELECT is(
  (SELECT user_id FROM public.obs_plugin_instances WHERE id = '5e219000-0000-4000-8000-0000000000d3'),
  '5e219000-0000-4000-8000-0000000000b1'::uuid, 'the plugin instance follows its OBS instance''s owner');
SELECT is_empty('SELECT pg_temp.open_wire_ids()', 'a new owner revokes the instance''s open session');
SET LOCAL ROLE service_role;
SELECT isnt(
  (SELECT revoked_at FROM public.obs_plugin_instances WHERE id = '5e219000-0000-4000-8000-0000000000d3'),
  NULL, 'and its token');
SELECT is_empty($$SELECT pg_temp.open_session('5e219000-0000-4000-8000-0000000000d3', repeat('e', 64), '00000000000000c3')$$,
  'the token of the old owner opens no session');

-- Table rules ------------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO public.obs_plugin_instances (user_id, kind, name, token_hash)
    VALUES ('5e219000-0000-4000-8000-0000000000a1', 'cloud', 'No instance', repeat('1', 64))$$,
  '23514', NULL, 'a cloud instance needs its OBS instance');
SELECT throws_ok(
  $$INSERT INTO public.obs_plugin_instances (user_id, kind, name, token_hash)
    VALUES ('5e219000-0000-4000-8000-0000000000a1', 'home', 'Twin', repeat('e', 64))$$,
  '23505', NULL, 'token hashes are unique');
SELECT throws_ok(
  $$INSERT INTO public.obs_plugin_instances (user_id, kind, name, obs_instance_id, token_hash)
    VALUES ('5e219000-0000-4000-8000-0000000000a1', 'cloud', 'Wrong owner', '5e219000-0000-4000-8000-0000000000c3', repeat('2', 64))$$,
  '23503', NULL, 'a cloud instance cannot be made for another account than its OBS instance''s');
SELECT throws_ok(
  $$INSERT INTO public.obs_plugin_instances (user_id, kind, name, obs_instance_id, token_hash)
    VALUES ('5e219000-0000-4000-8000-0000000000b1', 'cloud', 'Second', '5e219000-0000-4000-8000-0000000000c2', repeat('3', 64))$$,
  '23505', NULL, 'one plugin instance per OBS instance');

-- Purge ----------------------------------------------------------------------------------
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT public.purge_old_plugin_sessions()', '42501', NULL, 'a signed-in user cannot run the purge');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT throws_ok('SELECT public.purge_old_plugin_sessions()', '42501', NULL, 'the service role cannot run the purge, only the job can');
RESET ROLE;

-- f1..f3: expired, ended and revoked more than 7 days ago. f4..f6: the same, 6 days ago.
INSERT INTO public.plugin_sessions (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_at, expires_at, ended_at, revoked_at)
VALUES
  ('00000000000000f1', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '9 days', now() - interval '8 days', NULL, NULL),
  ('00000000000000f2', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '9 days', now() + interval '1 day', now() - interval '8 days', NULL),
  ('00000000000000f3', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '9 days', now() + interval '1 day', NULL, now() - interval '8 days'),
  ('00000000000000f4', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '7 days', now() - interval '6 days', NULL, NULL),
  ('00000000000000f5', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '7 days', now() + interval '1 day', now() - interval '6 days', NULL),
  ('00000000000000f6', '5e219000-0000-4000-8000-0000000000d4', '5e219000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1, now() - interval '7 days', now() + interval '1 day', NULL, now() - interval '6 days');
SELECT lives_ok('SELECT public.purge_old_plugin_sessions()', 'the purge runs');
SELECT results_eq(
  $$SELECT wire_id FROM public.plugin_sessions WHERE instance_id = '5e219000-0000-4000-8000-0000000000d4' ORDER BY wire_id$$,
  ARRAY['00000000000000f4', '00000000000000f5', '00000000000000f6'],
  'sessions that expired, ended or were revoked more than 7 days ago are gone, newer ones stay');
SELECT is(
  (SELECT count(*)::int FROM public.plugin_sessions WHERE wire_id IN ('00000000000000a2', '00000000000000c2')),
  2, 'the purge leaves this test''s recent sessions alone');
SELECT is(
  (SELECT command FROM cron.job WHERE jobname = 'purge-plugin-sessions'),
  ' SELECT public.purge_old_plugin_sessions(); ', 'the daily job runs the purge');

-- Deleting the cloud OBS instance removes its plugin instance and sessions.
DELETE FROM public.obs_instances WHERE id = '5e219000-0000-4000-8000-0000000000c2';
SELECT is_empty(
  $$SELECT 1 FROM public.obs_plugin_instances WHERE id = '5e219000-0000-4000-8000-0000000000d3'
    UNION ALL SELECT 1 FROM public.plugin_sessions WHERE instance_id = '5e219000-0000-4000-8000-0000000000d3'$$,
  'deleting the OBS instance removes its plugin instance and sessions');

-- Deleting an account removes its plugin instances and sessions.
SELECT isnt_empty(
  $$SELECT 1 FROM public.plugin_sessions WHERE user_id = '5e219000-0000-4000-8000-0000000000a1'$$,
  'the account still has sessions');
DELETE FROM auth.users WHERE id = '5e219000-0000-4000-8000-0000000000a1';
SELECT is_empty(
  $$SELECT 1 FROM public.obs_plugin_instances WHERE user_id = '5e219000-0000-4000-8000-0000000000a1'
    UNION ALL SELECT 1 FROM public.plugin_sessions WHERE user_id = '5e219000-0000-4000-8000-0000000000a1'$$,
  'deleting the account removes its plugin instances and sessions');

SELECT * FROM finish();
ROLLBACK;
