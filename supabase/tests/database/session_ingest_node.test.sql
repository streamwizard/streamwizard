-- Sessions bound to their ingest node (20261208120000): create_live_session
-- and create_plugin_session store p_node_id, default NULL, refuse an unknown
-- node, and a deleted node leaves its sessions unbound. Plugin address on
-- ingest_nodes.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e418000-0000-4000-8000-0000000000a1', 'swirl418-a@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('5e418000-0000-4000-8000-0000000000a2', '5e418000-0000-4000-8000-0000000000a1', 'swirl418-key-a'),
  ('5e418000-0000-4000-8000-0000000000a3', '5e418000-0000-4000-8000-0000000000a1', 'swirl418-key-a2');
INSERT INTO public.obs_plugin_instances (id, user_id, kind, name, token_hash) VALUES
  ('5e418000-0000-4000-8000-0000000000d1', '5e418000-0000-4000-8000-0000000000a1', 'home', 'PC', repeat('e', 64)),
  ('5e418000-0000-4000-8000-0000000000d2', '5e418000-0000-4000-8000-0000000000a1', 'home', 'PC 2', repeat('f', 64));
INSERT INTO public.ingest_nodes (id, name, status, plugin_host, plugin_port) VALUES
  ('5e418000-0000-4000-8000-0000000000e1', 'swirl418-node', 'linked', 'plugin.example.test', 7001);

CREATE FUNCTION pg_temp.open_live(p_key uuid, p_stream_key text, p_wire text, p_node uuid)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_live_session(
    '5e418000-0000-4000-8000-0000000000a1', p_key, p_stream_key, p_wire, 'ct', 'iv', 'tag', 1::smallint, NULL, 86400, NULL, p_node) s
$$;
CREATE FUNCTION pg_temp.open_plugin(p_instance uuid, p_hash text, p_wire text, p_node uuid)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_plugin_session(
    p_instance, p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, NULL, 86400, p_node) s
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_live(uuid, text, text, uuid), pg_temp.open_plugin(uuid, text, text, uuid) TO service_role;

SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_live('5e418000-0000-4000-8000-0000000000a2', 'swirl418-key-a', '41800000000000a1',
    '5e418000-0000-4000-8000-0000000000e1')$$,
  ARRAY['41800000000000a1'], 'a live session opens on a node');
SELECT is((SELECT node_id FROM public.live_sessions WHERE wire_id = '41800000000000a1'),
  '5e418000-0000-4000-8000-0000000000e1'::uuid, 'the live session stores its node');
SELECT results_eq($$SELECT s.wire_id FROM public.create_live_session('5e418000-0000-4000-8000-0000000000a1',
    '5e418000-0000-4000-8000-0000000000a3', 'swirl418-key-a2', '41800000000000a2', 'ct', 'iv', 'tag', 1::smallint, NULL) s$$,
  ARRAY['41800000000000a2'], 'the old call without a node still opens a live session');
SELECT ok((SELECT node_id IS NULL FROM public.live_sessions WHERE wire_id = '41800000000000a2'),
  'a live session without a node stores NULL');
SELECT throws_ok($$SELECT pg_temp.open_live('5e418000-0000-4000-8000-0000000000a3', 'swirl418-key-a2', '41800000000000a3',
    '5e418000-0000-4000-8000-0000000000ff')$$,
  '23503', NULL, 'a live session on an unknown node is refused');

SELECT results_eq($$SELECT pg_temp.open_plugin('5e418000-0000-4000-8000-0000000000d1', repeat('e', 64), '41800000000000d1',
    '5e418000-0000-4000-8000-0000000000e1')$$,
  ARRAY['41800000000000d1'], 'a plugin session opens on a node');
SELECT is((SELECT node_id FROM public.plugin_sessions WHERE wire_id = '41800000000000d1'),
  '5e418000-0000-4000-8000-0000000000e1'::uuid, 'the plugin session stores its node');
SELECT results_eq($$SELECT s.wire_id FROM public.create_plugin_session('5e418000-0000-4000-8000-0000000000d2', repeat('f', 64),
    '41800000000000d2', 'ct', 'iv', 'tag', 1::smallint, NULL) s$$,
  ARRAY['41800000000000d2'], 'the old call without a node still opens a plugin session');
SELECT ok((SELECT node_id IS NULL FROM public.plugin_sessions WHERE wire_id = '41800000000000d2'),
  'a plugin session without a node stores NULL');
SELECT throws_ok($$SELECT pg_temp.open_plugin('5e418000-0000-4000-8000-0000000000d2', repeat('f', 64), '41800000000000d3',
    '5e418000-0000-4000-8000-0000000000ff')$$,
  '23503', NULL, 'a plugin session on an unknown node is refused');
RESET ROLE;

SELECT throws_ok($$UPDATE public.ingest_nodes SET plugin_port = 70000 WHERE id = '5e418000-0000-4000-8000-0000000000e1'$$,
  '23514', NULL, 'a plugin port over 65535 is refused');

DELETE FROM public.ingest_nodes WHERE id = '5e418000-0000-4000-8000-0000000000e1';
SELECT ok((SELECT node_id IS NULL FROM public.live_sessions WHERE wire_id = '41800000000000a1'),
  'deleting the node unbinds its live sessions');
SELECT ok((SELECT node_id IS NULL FROM public.plugin_sessions WHERE wire_id = '41800000000000d1'),
  'deleting the node unbinds its plugin sessions');

SELECT * FROM finish();
ROLLBACK;
