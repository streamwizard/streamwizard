-- SWIRL-457 (20261211105833): a rotated or deactivated stream key ends its open
-- ingest sessions, so an SRT/SRTLA node's re-check stops the stream. Other
-- keys' sessions and already-ended rows are left alone.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54570000-0000-4000-8000-000000000001', 'swirl457@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('54570000-0000-4000-8000-0000000000a1', '54570000-0000-4000-8000-000000000001', 'swirl457-key-a'),
  ('54570000-0000-4000-8000-0000000000b1', '54570000-0000-4000-8000-000000000001', 'swirl457-key-b'),
  ('54570000-0000-4000-8000-0000000000c1', '54570000-0000-4000-8000-000000000001', 'swirl457-key-c');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, ended_at) VALUES
  ('54570000-0000-4000-8000-0000000000a2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000a1', 'srt', NULL),
  ('54570000-0000-4000-8000-0000000000a3', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000a1', 'srt', '2026-01-01 00:00:00+00'),
  ('54570000-0000-4000-8000-0000000000b2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000b1', 'srtla', NULL),
  ('54570000-0000-4000-8000-0000000000c2', '54570000-0000-4000-8000-000000000001', '54570000-0000-4000-8000-0000000000c1', 'srt', NULL);

CREATE FUNCTION pg_temp.open_ids() RETURNS SETOF uuid LANGUAGE sql AS $$
  SELECT id FROM public.ingest_sessions WHERE user_id = '54570000-0000-4000-8000-000000000001' AND ended_at IS NULL ORDER BY id
$$;

UPDATE public.ingest_stream_keys SET stream_key = 'swirl457-key-a-rotated' WHERE id = '54570000-0000-4000-8000-0000000000a1';
SELECT results_eq('SELECT pg_temp.open_ids()',
  ARRAY['54570000-0000-4000-8000-0000000000b2'::uuid, '54570000-0000-4000-8000-0000000000c2'::uuid],
  'rotating a key ends its open ingest session, not other keys''');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54570000-0000-4000-8000-0000000000a3'),
  '2026-01-01 00:00:00+00'::timestamptz, 'an already-ended session keeps its end time');

UPDATE public.ingest_stream_keys SET is_active = false WHERE id = '54570000-0000-4000-8000-0000000000b1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['54570000-0000-4000-8000-0000000000c2'::uuid],
  'turning a key off ends its open ingest session');

UPDATE public.ingest_stream_keys SET label = 'renamed', last_used_at = now() WHERE id = '54570000-0000-4000-8000-0000000000c1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['54570000-0000-4000-8000-0000000000c2'::uuid],
  'other key changes end nothing');

UPDATE public.ingest_stream_keys SET is_active = true WHERE id = '54570000-0000-4000-8000-0000000000b1';
SELECT results_eq('SELECT pg_temp.open_ids()', ARRAY['54570000-0000-4000-8000-0000000000c2'::uuid],
  'turning a key back on reopens nothing');

SELECT * FROM finish();
ROLLBACK;
