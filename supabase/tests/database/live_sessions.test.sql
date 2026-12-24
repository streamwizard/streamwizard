-- StreamWizard Live sessions (20270227100100): service role only, one open
-- session per stream key, a rotated or deactivated key revokes its open
-- sessions, and the latency budget per session.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgrowlocks WITH SCHEMA extensions;
SELECT plan(32);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e460000-0000-4000-8000-0000000000a1', 'live-sessions-a@test.local', '{"provider":"email"}', '{}'),
  ('5e460000-0000-4000-8000-0000000000b1', 'live-sessions-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('5e460000-0000-4000-8000-0000000000a2', '5e460000-0000-4000-8000-0000000000a1', repeat('a', 64), 'aaaaaaaa'),
  ('5e460000-0000-4000-8000-0000000000a3', '5e460000-0000-4000-8000-0000000000a1', repeat('b', 64), 'bbbbbbbb'),
  ('5e460000-0000-4000-8000-0000000000a4', '5e460000-0000-4000-8000-0000000000a1', repeat('c', 64), 'cccccccc');

CREATE FUNCTION pg_temp.open_session(p_key uuid, p_hash text, p_wire text)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_live_session(
    '5e460000-0000-4000-8000-0000000000a1', p_key, p_hash, p_wire, 'ct', 'iv', 'tag', 1::smallint, '10.0.0.1') s
$$;
-- This test's sessions only: the database it runs in may hold others.
CREATE FUNCTION pg_temp.open_wire_ids() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT wire_id FROM public.live_sessions
  WHERE revoked_at IS NULL AND ended_at IS NULL AND user_id = '5e460000-0000-4000-8000-0000000000a1'
  ORDER BY wire_id
$$;
CREATE FUNCTION pg_temp.open_with_latency(p_wire text, p_latency integer)
RETURNS SETOF integer LANGUAGE sql AS $$
  SELECT s.latency_ms FROM public.create_live_session(
    '5e460000-0000-4000-8000-0000000000a1', '5e460000-0000-4000-8000-0000000000a4', repeat('c', 64), p_wire,
    'ct', 'iv', 'tag', 1::smallint, NULL, 86400, p_latency) s
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_session(uuid, text, text), pg_temp.open_wire_ids(),
  pg_temp.open_with_latency(text, integer) TO service_role;

-- Clients get nothing ----------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.live_sessions', '42501', NULL, 'anon cannot read live sessions');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5e460000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok('SELECT 1 FROM public.live_sessions', '42501', NULL, 'the owner cannot read live sessions directly');
SELECT throws_ok(
  $$SELECT * FROM public.create_live_session('5e460000-0000-4000-8000-0000000000a1', '5e460000-0000-4000-8000-0000000000a2',
    repeat('a', 64), '00000000000000a1', 'ct', 'iv', 'tag', 1::smallint, NULL)$$,
  '42501', NULL, 'a signed-in user cannot open a session through the function');
RESET ROLE;

-- The service role opens sessions ---------------------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', repeat('a', 64), '00000000000000a1')$$,
  ARRAY['00000000000000a1'], 'the service role opens a session');
SELECT ok(
  (SELECT expires_at = created_at + interval '24 hours' FROM public.live_sessions WHERE wire_id = '00000000000000a1'),
  'a session expires 24 hours after it was created');
SELECT results_eq($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a3', repeat('b', 64), '00000000000000a3')$$,
  ARRAY['00000000000000a3'], 'a second key gets its own session');
RESET ROLE;
SELECT results_eq(
  $$SELECT l.modes FROM extensions.pgrowlocks('public.ingest_stream_keys') l
    JOIN public.ingest_stream_keys k ON k.ctid = l.locked_row WHERE k.user_id = '5e460000-0000-4000-8000-0000000000a1'$$,
  $$VALUES (ARRAY['For No Key Update']), (ARRAY['For No Key Update'])$$,
  'opening a session locks its key against changes, and lets an ingest session for that key open');
SET LOCAL ROLE service_role;

SELECT results_eq($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', repeat('a', 64), '00000000000000a2')$$,
  ARRAY['00000000000000a2'], 'a new session for the same key opens');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000a3'],
  'the new session revoked the key''s previous one, not the other key''s');

SELECT is_empty($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', repeat('9', 64), '00000000000000a4')$$,
  'no session when the hash is not the key''s any more');
SELECT is_empty($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', NULL, '00000000000000a4')$$,
  'no session without a hash to compare');
SELECT is_empty(
  $$SELECT s.wire_id FROM public.create_live_session('5e460000-0000-4000-8000-0000000000b1', '5e460000-0000-4000-8000-0000000000a2',
    repeat('a', 64), '00000000000000b1', 'ct', 'iv', 'tag', 1::smallint, NULL) s$$,
  'no session for a key the user does not own');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000a3'],
  'a refused open revokes nothing');

SELECT throws_ok($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a3', repeat('b', 64), '0000000000000000')$$,
  '23514', NULL, 'the all-zero wire id is refused');
SELECT throws_ok($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a3', repeat('b', 64), '00000000000000A3')$$,
  '23514', NULL, 'an upper-case wire id is refused');
SELECT throws_ok($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a3', repeat('b', 64), '00000000000000a2')$$,
  '23505', NULL, 'wire ids are unique');

-- Key changes revoke open sessions, as the service role writes them ----------------
UPDATE public.ingest_stream_keys SET label = 'Renamed', last_used_at = now() WHERE id = '5e460000-0000-4000-8000-0000000000a2';
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a2', '00000000000000a3'],
  'renaming or using a key keeps its session');

UPDATE public.ingest_stream_keys SET stream_key_hash = repeat('d', 64), stream_key_prefix = 'dddddddd'
WHERE id = '5e460000-0000-4000-8000-0000000000a2';
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a3'],
  'a new hash revokes the key''s open session, not the other key''s');

SELECT is_empty($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', repeat('a', 64), '00000000000000a5')$$,
  'the hash from before the rotation opens nothing');
SELECT results_eq($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a2', repeat('d', 64), '00000000000000a5')$$,
  ARRAY['00000000000000a5'], 'the new hash opens a session');
-- The way of writing a key from before the hash: ingest_stream_keys_hash_key
-- fills in the hash, which this statement doesn't name.
UPDATE public.ingest_stream_keys SET stream_key = 'live-sessions-rotated' WHERE id = '5e460000-0000-4000-8000-0000000000a2';
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000000a3'],
  'a new key written without its hash revokes the open session too');

UPDATE public.ingest_stream_keys SET is_active = false WHERE id = '5e460000-0000-4000-8000-0000000000a3';
SELECT is_empty('SELECT pg_temp.open_wire_ids()', 'turning a key off revokes its open session');
SELECT is_empty($$SELECT pg_temp.open_session('5e460000-0000-4000-8000-0000000000a3', repeat('b', 64), '00000000000000a6')$$,
  'a key that is off opens nothing');
RESET ROLE;

-- The plain stream_key column goes away later; the trigger must not hold on to it.
SELECT is_empty(
  $$SELECT a.attname FROM pg_depend d
    JOIN pg_trigger t ON t.oid = d.objid AND t.tgname = 'ingest_stream_keys_revoke_live_sessions'
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
    WHERE d.classid = 'pg_trigger'::regclass AND a.attname NOT IN ('stream_key_hash', 'is_active')$$,
  'the trigger depends on the hash and on is_active only');

-- Latency budget per session, on a third key so the checks above stay as they are
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT pg_temp.open_with_latency('00000000000000c1', 799)$$,
  '22023', NULL, 'a latency budget under 800 ms is refused');
SELECT throws_ok($$SELECT pg_temp.open_with_latency('00000000000000c1', 10001)$$,
  '22023', NULL, 'a latency budget over 10000 ms is refused');
SELECT results_eq($$SELECT pg_temp.open_with_latency('00000000000000c1', 8000)$$,
  ARRAY[8000], 'the function returns the stored latency budget');
SELECT is((SELECT latency_ms FROM public.live_sessions WHERE wire_id = '00000000000000c1'), 8000,
  'the latency budget is stored with the session');
SELECT lives_ok($$SELECT pg_temp.open_with_latency('00000000000000c2', NULL)$$, 'a session without a latency budget opens');
SELECT ok((SELECT latency_ms IS NULL FROM public.live_sessions WHERE wire_id = '00000000000000c2'),
  'no latency budget is stored as NULL');
RESET ROLE;

-- Deleting an account ------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM public.live_sessions WHERE user_id = '5e460000-0000-4000-8000-0000000000a1'), 6,
  'the account has its sessions, ended ones too');
SELECT public.delete_user_data_by_user_id('5e460000-0000-4000-8000-0000000000a1');
SELECT is_empty($$SELECT 1 FROM public.live_sessions WHERE user_id = '5e460000-0000-4000-8000-0000000000a1'$$,
  'deleting the account''s data removes its live sessions');

SELECT * FROM finish();
ROLLBACK;
