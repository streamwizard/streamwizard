-- Cloud OBS plugin tokens (20270227100200, 20270227100500): only the OBS instance's node,
-- new row, a new token on a live row revokes its sessions, a new token after
-- a revoke makes a new row, revoke is idempotent, another owner ends the token,
-- and deleting the OBS instance removes the plugin instance and its sessions.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e221000-0000-4000-8000-0000000000a1', 'cloud-plugin-a@test.local', '{"provider":"email"}', '{}'),
  ('5e221000-0000-4000-8000-0000000000b1', 'cloud-plugin-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES
  ('5e221000-0000-4000-8000-0000000000c1', 'cloud-plugin-node', 4),
  ('5e221000-0000-4000-8000-0000000000c9', 'cloud-plugin-other-node', 4);
INSERT INTO public.obs_instances (id, user_id, node_id, container_name, resolution, vram_allocated_mb, memory_mb, cpu_quota, shm_size) VALUES
  ('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000a1', '5e221000-0000-4000-8000-0000000000c1', 'cloud-plugin-a', '1080p', 512, 2048, 2, '1g');

CREATE FUNCTION pg_temp.plugin_row() RETURNS SETOF public.obs_plugin_instances LANGUAGE sql AS $$
  SELECT * FROM public.obs_plugin_instances WHERE obs_instance_id = '5e221000-0000-4000-8000-0000000000c2'
$$;
CREATE FUNCTION pg_temp.open_session(p_hash text, p_wire text) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_plugin_session(
    (SELECT id FROM pg_temp.plugin_row()), p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, NULL, 3600) s
$$;
CREATE FUNCTION pg_temp.open_count() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.plugin_sessions s
  JOIN public.obs_plugin_instances i ON i.id = s.instance_id
  WHERE i.obs_instance_id = '5e221000-0000-4000-8000-0000000000c2' AND s.revoked_at IS NULL AND s.ended_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION pg_temp.plugin_row(), pg_temp.open_session(text, text), pg_temp.open_count() TO service_role;

-- Clients get nothing --------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$SELECT public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('1', 64))$$,
  '42501', NULL, 'anon cannot issue a token');
SELECT throws_ok(
  $$SELECT public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1')$$,
  '42501', NULL, 'anon cannot revoke a token');
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5e221000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$SELECT public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('1', 64))$$,
  '42501', NULL, 'the owner cannot issue a token');
SELECT throws_ok(
  $$SELECT public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1')$$,
  '42501', NULL, 'the owner cannot revoke a token');
RESET ROLE;

SET LOCAL ROLE service_role;

-- Another node ---------------------------------------------------------------
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c9', repeat('1', 64)),
  false, 'another node cannot issue a token');
SELECT is(public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c9'),
  false, 'another node cannot revoke a token');
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000ff', '5e221000-0000-4000-8000-0000000000c1', repeat('1', 64)),
  false, 'no token for an unknown OBS instance');
SELECT is((SELECT count(*) FROM pg_temp.plugin_row()), 0::bigint, 'nothing was written');
SELECT is(public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1'),
  true, 'revoke without a token row is fine');

-- New row --------------------------------------------------------------------
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('1', 64)),
  true, 'the node issues a token');
SELECT results_eq(
  $$SELECT user_id, kind, token_hash, revoked_at FROM pg_temp.plugin_row()$$,
  $$VALUES ('5e221000-0000-4000-8000-0000000000a1'::uuid, 'cloud'::text, repeat('1', 64), NULL::timestamptz)$$,
  'a cloud row with the OBS instance owner and the token hash');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('1', 64), '221000000000000a')), 1::bigint, 'the token opens a session');

-- Replace a live row ---------------------------------------------------------
CREATE TEMP TABLE first_row ON COMMIT DROP AS SELECT id FROM pg_temp.plugin_row();
GRANT SELECT ON first_row TO service_role;
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('2', 64)),
  true, 'a new token for the live row');
SELECT results_eq($$SELECT id, token_hash FROM pg_temp.plugin_row()$$,
  $$SELECT id, repeat('2', 64) FROM first_row$$, 'same row, new token hash');
SELECT is(pg_temp.open_count(), 0::bigint, 'the old session is revoked');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('1', 64), '221000000000000b')), 0::bigint, 'the old token opens nothing');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('2', 64), '221000000000000c')), 1::bigint, 'the new token opens a session');

-- Revoke, then a new token ---------------------------------------------------
SELECT is(public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1'),
  true, 'the node revokes the token');
SELECT ok((SELECT revoked_at IS NOT NULL FROM pg_temp.plugin_row()) AND pg_temp.open_count() = 0,
  'the row is revoked and its session too');
SELECT is(public.revoke_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1'),
  true, 'a second revoke is fine');
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('3', 64)),
  true, 'a new token after the revoke');
SELECT ok((SELECT id <> (SELECT id FROM first_row) AND revoked_at IS NULL AND token_hash = repeat('3', 64) FROM pg_temp.plugin_row()),
  'a new live row replaces the revoked one');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('3', 64), '221000000000000d')), 1::bigint, 'the new token opens a session');

-- Another owner --------------------------------------------------------------
UPDATE public.obs_instances SET user_id = '5e221000-0000-4000-8000-0000000000b1' WHERE id = '5e221000-0000-4000-8000-0000000000c2';
SELECT ok((SELECT user_id = '5e221000-0000-4000-8000-0000000000b1' AND revoked_at IS NOT NULL FROM pg_temp.plugin_row()),
  'the new owner gets the row, and the token of the old owner is revoked');
SELECT is(pg_temp.open_count(), 0::bigint, 'the session of the old owner is over');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('3', 64), '221000000000000e')), 0::bigint, 'the old token opens nothing');
SELECT is(public.issue_cloud_plugin_token('5e221000-0000-4000-8000-0000000000c2', '5e221000-0000-4000-8000-0000000000c1', repeat('4', 64)),
  true, 'the instance gets a new token at its next start');
SELECT is((SELECT count(*) FROM pg_temp.open_session(repeat('4', 64), '221000000000000f')), 1::bigint, 'the new token opens a session');

-- Deleting the OBS instance --------------------------------------------------
RESET ROLE;
DELETE FROM public.obs_instances WHERE id = '5e221000-0000-4000-8000-0000000000c2';
SELECT is((SELECT count(*) FROM public.plugin_sessions WHERE wire_id LIKE '221000%'), 0::bigint,
  'deleting the OBS instance removes its plugin instance and sessions');

SELECT * FROM finish();
ROLLBACK;
