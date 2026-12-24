-- Sessions bound to their ingest node (20270227100100, 20270227100200): create_live_session
-- and create_plugin_session store p_node_id, default NULL, refuse an unknown
-- node, and a deleted node leaves its sessions unbound, the open ones revoked.
-- Plugin address on ingest_nodes.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(18);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e418000-0000-4000-8000-0000000000a1', 'session-node@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('5e418000-0000-4000-8000-0000000000a2', '5e418000-0000-4000-8000-0000000000a1', repeat('a', 64), 'aaaaaaaa'),
  ('5e418000-0000-4000-8000-0000000000a3', '5e418000-0000-4000-8000-0000000000a1', repeat('b', 64), 'bbbbbbbb');
INSERT INTO public.obs_plugin_instances (id, user_id, kind, name, token_hash) VALUES
  ('5e418000-0000-4000-8000-0000000000d1', '5e418000-0000-4000-8000-0000000000a1', 'home', 'PC', repeat('e', 64)),
  ('5e418000-0000-4000-8000-0000000000d2', '5e418000-0000-4000-8000-0000000000a1', 'home', 'PC 2', repeat('f', 64));
INSERT INTO public.ingest_nodes (id, name, status, plugin_host, plugin_port) VALUES
  ('5e418000-0000-4000-8000-0000000000e1', 'session-node', 'linked', 'plugin.example.test', 7001);

CREATE FUNCTION pg_temp.open_live(p_key uuid, p_hash text, p_wire text, p_node uuid)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_live_session(
    '5e418000-0000-4000-8000-0000000000a1', p_key, p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, NULL, 86400, NULL, p_node) s
$$;
CREATE FUNCTION pg_temp.open_plugin(p_instance uuid, p_hash text, p_wire text, p_node uuid)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_plugin_session(
    p_instance, p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, NULL, 86400, p_node) s
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_live(uuid, text, text, uuid), pg_temp.open_plugin(uuid, text, text, uuid) TO service_role;

SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_live('5e418000-0000-4000-8000-0000000000a2', repeat('a', 64), '41800000000000a1',
    '5e418000-0000-4000-8000-0000000000e1')$$,
  ARRAY['41800000000000a1'], 'a live session opens on a node');
SELECT is((SELECT node_id FROM public.live_sessions WHERE wire_id = '41800000000000a1'),
  '5e418000-0000-4000-8000-0000000000e1'::uuid, 'the live session stores its node');
SELECT results_eq($$SELECT s.wire_id FROM public.create_live_session('5e418000-0000-4000-8000-0000000000a1',
    '5e418000-0000-4000-8000-0000000000a3', repeat('b', 64), '41800000000000a2', 'ct', 'iv', 'tag', 1::smallint, NULL) s$$,
  ARRAY['41800000000000a2'], 'a call without a node still opens a live session');
SELECT ok((SELECT node_id IS NULL FROM public.live_sessions WHERE wire_id = '41800000000000a2'),
  'a live session without a node stores NULL');
SELECT throws_ok($$SELECT pg_temp.open_live('5e418000-0000-4000-8000-0000000000a3', repeat('b', 64), '41800000000000a3',
    '5e418000-0000-4000-8000-0000000000ff')$$,
  '23503', NULL, 'a live session on an unknown node is refused');

SELECT results_eq($$SELECT pg_temp.open_plugin('5e418000-0000-4000-8000-0000000000d1', repeat('e', 64), '41800000000000d1',
    '5e418000-0000-4000-8000-0000000000e1')$$,
  ARRAY['41800000000000d1'], 'a plugin session opens on a node');
SELECT is((SELECT node_id FROM public.plugin_sessions WHERE wire_id = '41800000000000d1'),
  '5e418000-0000-4000-8000-0000000000e1'::uuid, 'the plugin session stores its node');
SELECT results_eq($$SELECT s.wire_id FROM public.create_plugin_session('5e418000-0000-4000-8000-0000000000d2', repeat('f', 64),
    '41800000000000d2', 'ct', 'iv', 'tag', 1::smallint, NULL) s$$,
  ARRAY['41800000000000d2'], 'a call without a node still opens a plugin session');
SELECT ok((SELECT node_id IS NULL FROM public.plugin_sessions WHERE wire_id = '41800000000000d2'),
  'a plugin session without a node stores NULL');
SELECT throws_ok($$SELECT pg_temp.open_plugin('5e418000-0000-4000-8000-0000000000d2', repeat('f', 64), '41800000000000d3',
    '5e418000-0000-4000-8000-0000000000ff')$$,
  '23503', NULL, 'a plugin session on an unknown node is refused');
RESET ROLE;

SELECT throws_ok($$UPDATE public.ingest_nodes SET plugin_port = 70000 WHERE id = '5e418000-0000-4000-8000-0000000000e1'$$,
  '23514', NULL, 'a plugin port over 65535 is refused');

-- A session of the node that ended before the node goes.
INSERT INTO public.live_sessions (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, node_id, ended_at) VALUES
  ('41800000000000a4', '5e418000-0000-4000-8000-0000000000a1', '5e418000-0000-4000-8000-0000000000a2', 'ct', 'iv', 'tag', 1,
   '5e418000-0000-4000-8000-0000000000e1', now());

-- The way web-admin deletes a node.
SET LOCAL ROLE service_role;
SELECT lives_ok($$DELETE FROM public.ingest_nodes WHERE id = '5e418000-0000-4000-8000-0000000000e1'$$,
  'the service role deletes a node with open sessions');
SELECT results_eq(
  $$SELECT wire_id, revoked_at IS NOT NULL FROM public.live_sessions
    WHERE user_id = '5e418000-0000-4000-8000-0000000000a1' ORDER BY wire_id$$,
  $$VALUES ('41800000000000a1', true), ('41800000000000a2', false), ('41800000000000a4', false)$$,
  'deleting the node revokes its open live session, not one without a node or one that had ended');
SELECT results_eq(
  $$SELECT wire_id, revoked_at IS NOT NULL FROM public.plugin_sessions
    WHERE user_id = '5e418000-0000-4000-8000-0000000000a1' ORDER BY wire_id$$,
  $$VALUES ('41800000000000d1', true), ('41800000000000d2', false)$$,
  'deleting the node revokes its open plugin session, not one without a node');
SELECT is_empty($$SELECT * FROM public.renew_live_session('41800000000000a1', '5e418000-0000-4000-8000-0000000000a1', 3600)$$,
  'a live session of a deleted node is not renewed');
SELECT is_empty($$SELECT * FROM public.renew_plugin_session('41800000000000d1', '5e418000-0000-4000-8000-0000000000d1', 3600)$$,
  'a plugin session of a deleted node is not renewed');
RESET ROLE;
SELECT ok((SELECT node_id IS NULL FROM public.live_sessions WHERE wire_id = '41800000000000a1'),
  'deleting the node unbinds its live sessions');
SELECT ok((SELECT node_id IS NULL FROM public.plugin_sessions WHERE wire_id = '41800000000000d1'),
  'deleting the node unbinds its plugin sessions');

SELECT * FROM finish();
ROLLBACK;
