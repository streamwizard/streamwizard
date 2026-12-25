-- A rotated or deactivated stream key ends its open ingest sessions
-- (20270227100100), so a node's next check stops the stream. Other keys'
-- sessions and already-ended rows are left alone.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(7);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54570000-0000-4000-8000-000000000001', 'key-revoke@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('54570000-0000-4000-8000-0000000000a1', '54570000-0000-4000-8000-000000000001', repeat('a', 64), 'aaaaaaaa'),
  ('54570000-0000-4000-8000-0000000000b1', '54570000-0000-4000-8000-000000000001', repeat('b', 64), 'bbbbbbbb'),
  ('54570000-0000-4000-8000-0000000000c1', '54570000-0000-4000-8000-000000000001', repeat('c', 64), 'cccccccc'),
  ('54570000-0000-4000-8000-0000000000d1', '54570000-0000-4000-8000-000000000001', repeat('d', 64), 'dddddddd');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, ended_at) VALUES
  ('54570000-0000-4000-8000-0000000000a2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000a1', 'srt', NULL),
  ('54570000-0000-4000-8000-0000000000a3', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000a1', 'srt', '2026-01-01 00:00:00+00'),
  ('54570000-0000-4000-8000-0000000000b2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000b1', 'srtla', NULL),
  ('54570000-0000-4000-8000-0000000000c2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000c1', 'srt', NULL),
  ('54570000-0000-4000-8000-0000000000d2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000d1', 'swl', NULL);

-- The last two characters of the ids of the open sessions.
CREATE FUNCTION pg_temp.open_ids() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT right(id::text, 2) FROM public.ingest_sessions
  WHERE user_id = '54570000-0000-4000-8000-000000000001' AND ended_at IS NULL ORDER BY id
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_ids() TO service_role;

SET LOCAL ROLE service_role;
-- The way the dashboard rotates a key: the new hash, and no plain key.
UPDATE public.ingest_stream_keys SET stream_key = NULL, stream_key_hash = repeat('e', 64), stream_key_prefix = 'eeeeeeee'
WHERE id = '54570000-0000-4000-8000-0000000000a1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['b2', 'c2', 'd2'],
  'a new hash ends the key''s open ingest session, not other keys''');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54570000-0000-4000-8000-0000000000a3'),
  '2026-01-01 00:00:00+00'::timestamptz, 'an already-ended session keeps its end time');

-- The way of writing a key from before the hash: a trigger fills in the hash.
UPDATE public.ingest_stream_keys SET stream_key = 'key-revoke-rotated' WHERE id = '54570000-0000-4000-8000-0000000000d1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['b2', 'c2'],
  'a new key written without its hash ends the open ingest session too');

UPDATE public.ingest_stream_keys SET is_active = false WHERE id = '54570000-0000-4000-8000-0000000000b1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['c2'], 'turning a key off ends its open ingest session');

UPDATE public.ingest_stream_keys SET label = 'renamed', last_used_at = now() WHERE id = '54570000-0000-4000-8000-0000000000c1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['c2'], 'other key changes end nothing');

UPDATE public.ingest_stream_keys SET stream_key_hash = stream_key_hash WHERE id = '54570000-0000-4000-8000-0000000000c1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['c2'], 'writing the same hash again ends nothing');

UPDATE public.ingest_stream_keys SET is_active = true WHERE id = '54570000-0000-4000-8000-0000000000b1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['c2'], 'turning a key back on reopens nothing');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
