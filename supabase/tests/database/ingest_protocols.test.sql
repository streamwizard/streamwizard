-- The protocols an ingest session and its stats rows may carry
-- (20270226230000): RTMP, SRT, SRTLA and swl, the StreamWizard phone apps' own.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a8830000-0000-4000-8000-0000000000a1', 'ingest-protocol@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('a8830000-0000-4000-8000-0000000000e1', 'a8830000-0000-4000-8000-0000000000a1', repeat('c', 64), 'cccccccc');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol) VALUES
  ('a8830000-0000-4000-8000-0000000000c1', 'a8830000-0000-4000-8000-0000000000a1', 'a8830000-0000-4000-8000-0000000000e1', 'srt');

SELECT lives_ok(
  format($$INSERT INTO public.ingest_sessions (user_id, key_id, protocol) VALUES
    ('a8830000-0000-4000-8000-0000000000a1', 'a8830000-0000-4000-8000-0000000000e1', %L)$$, protocol),
  format('a session over %s can be opened', protocol))
FROM unnest(ARRAY['rtmp', 'srt', 'srtla', 'swl']) AS protocol;
SELECT throws_ok(
  $$INSERT INTO public.ingest_sessions (user_id, key_id, protocol) VALUES
    ('a8830000-0000-4000-8000-0000000000a1', 'a8830000-0000-4000-8000-0000000000e1', 'webrtc')$$,
  '23514', NULL, 'a session over another protocol cannot');

SELECT lives_ok(
  format($$INSERT INTO public.ingest_session_stats (session_id, user_id, protocol) VALUES
    ('a8830000-0000-4000-8000-0000000000c1', 'a8830000-0000-4000-8000-0000000000a1', %L)$$, protocol),
  format('stats of a session over %s can be stored', protocol))
FROM unnest(ARRAY['rtmp', 'srt', 'srtla', 'swl']) AS protocol;
SELECT throws_ok(
  $$INSERT INTO public.ingest_session_stats (session_id, user_id, protocol) VALUES
    ('a8830000-0000-4000-8000-0000000000c1', 'a8830000-0000-4000-8000-0000000000a1', 'webrtc')$$,
  '23514', NULL, 'stats of a session over another protocol cannot');

SELECT is(
  (SELECT count(*) FROM pg_constraint
    WHERE conname IN ('ingest_sessions_protocol_check', 'ingest_session_stats_protocol_check') AND convalidated),
  2::bigint, 'both checks hold for every row');

SELECT * FROM finish();
ROLLBACK;
