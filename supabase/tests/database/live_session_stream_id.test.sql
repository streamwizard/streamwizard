-- One phone's recovery can't take the stream from another phone (20270315163000):
-- create_live_session with p_stream_id and p_recovering.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e882000-0000-4000-8000-0000000000a1', 'live-stream-id@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('5e882000-0000-4000-8000-0000000000a2', '5e882000-0000-4000-8000-0000000000a1', repeat('8', 64), '88888888'),
  ('5e882000-0000-4000-8000-0000000000a3', '5e882000-0000-4000-8000-0000000000a1', repeat('7', 64), '77777777');

-- Phone A and B stream with these ids.
CREATE FUNCTION pg_temp.a() RETURNS uuid LANGUAGE sql AS $$ SELECT 'aaaaaaaa-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.b() RETURNS uuid LANGUAGE sql AS $$ SELECT 'bbbbbbbb-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.open_session(p_wire text, p_stream uuid, p_recovering boolean)
RETURNS SETOF text LANGUAGE sql AS $$
  SELECT s.wire_id FROM public.create_live_session(
    '5e882000-0000-4000-8000-0000000000a1', '5e882000-0000-4000-8000-0000000000a2', repeat('8', 64), p_wire,
    'ct', 'iv', 'tag', 1::smallint, p_stream_id => p_stream, p_recovering => p_recovering) s
$$;
CREATE FUNCTION pg_temp.open_wire_ids() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT wire_id FROM public.live_sessions
  WHERE revoked_at IS NULL AND ended_at IS NULL AND key_id = '5e882000-0000-4000-8000-0000000000a2'
  ORDER BY wire_id
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882a1', pg_temp.a(), true)$$,
  ARRAY['00000000000882a1'], 'recovery opens a session when the key has none open');
SELECT is((SELECT stream_id FROM public.live_sessions WHERE wire_id = '00000000000882a1'), pg_temp.a(),
  'the stream id is stored with the session');
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882a2', pg_temp.a(), true)$$,
  ARRAY['00000000000882a2'], 'recovery replaces a session of its own stream, also one whose answer was lost');

SELECT results_eq($$SELECT pg_temp.open_session('00000000000882b1', pg_temp.b(), false)$$,
  ARRAY['00000000000882b1'], 'a person who goes live on another phone takes over');
SELECT throws_ok($$SELECT pg_temp.open_session('00000000000882a3', pg_temp.a(), true)$$,
  'LS409', NULL, 'the first phone''s recovery is refused');
SELECT results_eq('SELECT pg_temp.open_wire_ids()', ARRAY['00000000000882b1'], 'a refused recovery changes nothing');
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882a3', pg_temp.a(), false)$$,
  ARRAY['00000000000882a3'], 'a person can take the stream back');
SELECT throws_ok($$SELECT pg_temp.open_session('00000000000882b2', pg_temp.b(), true)$$,
  'LS409', NULL, 'and then the second phone''s recovery is refused');

UPDATE public.live_sessions SET ended_at = now() WHERE wire_id = '00000000000882a3';
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882b2', pg_temp.b(), true)$$,
  ARRAY['00000000000882b2'], 'an ended session of another stream stops nobody');
UPDATE public.live_sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
WHERE wire_id = '00000000000882b2';
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882a4', pg_temp.a(), true)$$,
  ARRAY['00000000000882a4'], 'nor does an expired one');

-- An app without stream ids.
SELECT results_eq($$SELECT pg_temp.open_session('00000000000882c1', NULL, false)$$,
  ARRAY['00000000000882c1'], 'a session without a stream id opens');
SELECT throws_ok($$SELECT pg_temp.open_session('00000000000882a5', pg_temp.a(), true)$$,
  'LS409', NULL, 'and counts as another stream');
SELECT throws_ok($$SELECT pg_temp.open_session('00000000000882a5', NULL, true)$$,
  '22023', NULL, 'recovery without a stream id is refused');

SELECT lives_ok($$SELECT * FROM public.create_live_session(
    '5e882000-0000-4000-8000-0000000000a1', '5e882000-0000-4000-8000-0000000000a3', repeat('7', 64), '00000000000882d1',
    'ct', 'iv', 'tag', 1::smallint, p_stream_id => pg_temp.a(), p_recovering => true)$$,
  'another stream on another key stops nobody');
RESET ROLE;

SELECT ok(NOT has_function_privilege('authenticated',
  'public.create_live_session(uuid,uuid,text,text,text,text,text,smallint,inet,integer,integer,uuid,integer,uuid,boolean)', 'EXECUTE'),
  'a signed-in user cannot call it');

SELECT * FROM finish();
ROLLBACK;
