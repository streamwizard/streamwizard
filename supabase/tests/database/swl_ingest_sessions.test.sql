-- StreamWizard Live on the ingest tables (20261208120000): 'swl' rows and
-- stats, one open ingest session per live session and node, and the stream key's
-- outage thresholds within the ingest's rules.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e139000-0000-4000-8000-0000000000a1', 'swirl139-a@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('5e139000-0000-4000-8000-0000000000b1', '5e139000-0000-4000-8000-0000000000a1', 'swirl139-key');
INSERT INTO public.live_sessions (id, wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version) VALUES
  ('5e139000-0000-4000-8000-0000000000c1', '00000000005e1391', '5e139000-0000-4000-8000-0000000000a1',
   '5e139000-0000-4000-8000-0000000000b1', 'ct', 'iv', 'tag', 1);
INSERT INTO public.ingest_nodes (id, name, status) VALUES
  ('5e139000-0000-4000-8000-0000000000e1', 'swirl139-node-a', 'linked'),
  ('5e139000-0000-4000-8000-0000000000e2', 'swirl139-node-b', 'linked');

CREATE FUNCTION pg_temp.open_row(p_id uuid, p_live uuid, p_node uuid DEFAULT '5e139000-0000-4000-8000-0000000000e1')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, live_session_id, node_id)
  VALUES (p_id, '5e139000-0000-4000-8000-0000000000a1', '5e139000-0000-4000-8000-0000000000b1', 'swl', p_live, p_node)
$$;
CREATE FUNCTION pg_temp.set_outage(p_deg integer, p_down integer, p_back integer) RETURNS void LANGUAGE sql AS $$
  UPDATE public.ingest_stream_keys
  SET outage_degraded_ms = p_deg, outage_down_ms = p_down, outage_back_ms = p_back
  WHERE id = '5e139000-0000-4000-8000-0000000000b1'
$$;

-- swl rows ---------------------------------------------------------------------
SELECT lives_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d1', '5e139000-0000-4000-8000-0000000000c1')$$,
  'an swl session row with its live session opens');
SELECT lives_ok(
  $$INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, kbps)
    VALUES ('5e139000-0000-4000-8000-0000000000d1', '5e139000-0000-4000-8000-0000000000a1', 'swl', 630)$$,
  'an swl stats row is stored');
SELECT throws_ok(
  $$INSERT INTO public.ingest_sessions (user_id, key_id, protocol)
    VALUES ('5e139000-0000-4000-8000-0000000000a1', '5e139000-0000-4000-8000-0000000000b1', 'webrtc')$$,
  '23514', NULL, 'an unknown protocol is still refused');
SELECT throws_ok(
  $$INSERT INTO public.ingest_session_stats (session_id, user_id, protocol)
    VALUES ('5e139000-0000-4000-8000-0000000000d1', '5e139000-0000-4000-8000-0000000000a1', 'webrtc')$$,
  '23514', NULL, 'an unknown protocol is still refused for stats');

SELECT is(
  (SELECT bool_and(convalidated) FROM pg_constraint WHERE conname IN (
     'ingest_sessions_protocol_check', 'ingest_session_stats_protocol_check',
     'ingest_sessions_live_session_id_fkey', 'ingest_stream_keys_outage_check')),
  true, 'the NOT VALID constraints were validated');

-- One open row per live session and node ---------------------------------------
SELECT throws_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d2', '5e139000-0000-4000-8000-0000000000c1')$$,
  '23505', NULL, 'a second open row for the same live session on the same node is refused');
SELECT lives_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d3', '5e139000-0000-4000-8000-0000000000c1',
                            '5e139000-0000-4000-8000-0000000000e2')$$,
  'another node opens one: a stale row on a dead node does not block it');
UPDATE public.ingest_sessions SET ended_at = now() WHERE id = '5e139000-0000-4000-8000-0000000000d1';
SELECT lives_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d2', '5e139000-0000-4000-8000-0000000000c1')$$,
  'once the old row ended, a new one opens');
SELECT lives_ok(
  $$INSERT INTO public.ingest_sessions (user_id, key_id, protocol)
    VALUES ('5e139000-0000-4000-8000-0000000000a1', '5e139000-0000-4000-8000-0000000000b1', 'srt'),
           ('5e139000-0000-4000-8000-0000000000a1', '5e139000-0000-4000-8000-0000000000b1', 'srt')$$,
  'stream-key rows without a live session are not limited');
DELETE FROM public.live_sessions WHERE id = '5e139000-0000-4000-8000-0000000000c1';
SELECT is(
  (SELECT count(*)::int FROM public.ingest_sessions
   WHERE id IN ('5e139000-0000-4000-8000-0000000000d1', '5e139000-0000-4000-8000-0000000000d2',
                '5e139000-0000-4000-8000-0000000000d3') AND live_session_id IS NULL),
  3, 'deleting the live session keeps its ingest rows');

-- Outage thresholds ----------------------------------------------------------------
SELECT is(
  (SELECT row(outage_degraded_ms, outage_down_ms, outage_back_ms)::text FROM public.ingest_stream_keys
   WHERE id = '5e139000-0000-4000-8000-0000000000b1'),
  '(,,)', 'a key has no thresholds of its own by default');
SELECT lives_ok($$SELECT pg_temp.set_outage(800, 5000, 0)$$, 'a full valid set is stored');
SELECT lives_ok($$SELECT pg_temp.set_outage(NULL, 1000, NULL)$$, 'down alone above the default degraded (500)');
SELECT lives_ok($$SELECT pg_temp.set_outage(10000, 60000, 60000)$$, 'the upper limits are allowed');
SELECT throws_ok($$SELECT pg_temp.set_outage(99, NULL, NULL)$$, '23514', NULL, 'degraded below 100 is refused');
SELECT throws_ok($$SELECT pg_temp.set_outage(800, 800, NULL)$$, '23514', NULL, 'down not above degraded is refused');
SELECT throws_ok($$SELECT pg_temp.set_outage(4000, NULL, NULL)$$, '23514', NULL,
  'degraded above the default down (3000) is refused');
SELECT throws_ok($$SELECT pg_temp.set_outage(NULL, 60001, NULL)$$, '23514', NULL, 'down above 60000 is refused');
SELECT throws_ok($$SELECT pg_temp.set_outage(NULL, NULL, -1)$$, '23514', NULL, 'a negative back is refused');

SELECT * FROM finish();
ROLLBACK;
