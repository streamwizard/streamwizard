-- StreamWizard Live on the ingest tables (20270227100300, 20270227100310): 'swl' rows and
-- stats, one open ingest session per live session and node, the stream key's
-- outage thresholds within the ingest's rules, and its encrypted SRT passphrase.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(26);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e139000-0000-4000-8000-0000000000a1', 'swl-sessions@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('5e139000-0000-4000-8000-0000000000b1', '5e139000-0000-4000-8000-0000000000a1', repeat('a', 64), 'aaaaaaaa');
INSERT INTO public.live_sessions (id, wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version) VALUES
  ('5e139000-0000-4000-8000-0000000000c1', '00000000005e1391', '5e139000-0000-4000-8000-0000000000a1',
   '5e139000-0000-4000-8000-0000000000b1', 'ct', 'iv', 'tag', 1);
INSERT INTO public.ingest_nodes (id, name, status) VALUES
  ('5e139000-0000-4000-8000-0000000000e1', 'swl-sessions-node-a', 'linked'),
  ('5e139000-0000-4000-8000-0000000000e2', 'swl-sessions-node-b', 'linked');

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
     'ingest_sessions_live_session_id_fkey', 'ingest_stream_keys_outage_check',
     'ingest_stream_keys_srt_passphrase_check')),
  true, 'the constraints are valid');

-- One open row per live session and node ---------------------------------------
SELECT throws_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d2', '5e139000-0000-4000-8000-0000000000c1')$$,
  '23505', NULL, 'a second open row for the same live session on the same node is refused');
SELECT lives_ok(
  $$SELECT pg_temp.open_row('5e139000-0000-4000-8000-0000000000d3', '5e139000-0000-4000-8000-0000000000c1',
                            '5e139000-0000-4000-8000-0000000000e2')$$,
  'another node opens one: an old row on a node that is gone does not block it');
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

-- SRT passphrase -------------------------------------------------------------------
CREATE FUNCTION pg_temp.set_passphrase(p_ciphertext text, p_iv text, p_tag text) RETURNS void LANGUAGE sql AS $$
  UPDATE public.ingest_stream_keys
  SET srt_passphrase_ciphertext = p_ciphertext, srt_passphrase_iv = p_iv, srt_passphrase_tag = p_tag
  WHERE id = '5e139000-0000-4000-8000-0000000000b1'
$$;
SELECT is(
  (SELECT num_nonnulls(srt_passphrase_ciphertext, srt_passphrase_iv, srt_passphrase_tag) FROM public.ingest_stream_keys
   WHERE id = '5e139000-0000-4000-8000-0000000000b1'),
  0, 'a key has no passphrase by default');
SELECT lives_ok($$SELECT pg_temp.set_passphrase('Y2lwaGVy', 'aXY=', 'dGFn')$$, 'the three encrypted parts are stored together');
SELECT throws_ok($$SELECT pg_temp.set_passphrase(NULL, 'aXY=', 'dGFn')$$, '23514', NULL, 'no iv and tag without the ciphertext');
SELECT throws_ok($$SELECT pg_temp.set_passphrase('Y2lwaGVy', NULL, 'dGFn')$$, '23514', NULL, 'no ciphertext without its iv');
SELECT throws_ok($$SELECT pg_temp.set_passphrase('Y2lwaGVy', 'aXY=', NULL)$$, '23514', NULL, 'no ciphertext without its tag');
SELECT lives_ok($$SELECT pg_temp.set_passphrase(NULL, NULL, NULL)$$, 'a passphrase is taken off by clearing all three');
SELECT hasnt_column('public', 'ingest_stream_keys', 'srt_passphrase', 'there is no column for the passphrase itself');

SELECT * FROM finish();
ROLLBACK;
