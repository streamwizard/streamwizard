-- ingest_sessions.stream_key_prefix (20261231100000) says which key a session
-- was opened with. A key keeps its id when it is rotated, so rest-api compares
-- the session's prefix with the key's to see whether a running session may go on.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a5100000-0000-4000-8000-0000000000a1', 'session-key-a@test.local', '{"provider":"email"}', '{}'),
  ('a5100000-0000-4000-8000-0000000000b1', 'session-key-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('a5100000-0000-4000-8000-0000000000e1', 'a5100000-0000-4000-8000-0000000000a1', repeat('a', 64), 'aaaaaaaa');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, stream_key_prefix) VALUES
  ('a5100000-0000-4000-8000-0000000000c1', 'a5100000-0000-4000-8000-0000000000a1', 'a5100000-0000-4000-8000-0000000000e1', 'srt', 'aaaaaaaa');

SELECT lives_ok(
  $$INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol) VALUES
    ('a5100000-0000-4000-8000-0000000000c2', 'a5100000-0000-4000-8000-0000000000a1', 'a5100000-0000-4000-8000-0000000000e1', 'srt')$$,
  'a session can be opened without a prefix (the previous deploy)');

UPDATE public.ingest_stream_keys SET stream_key_hash = repeat('b', 64), stream_key_prefix = 'bbbbbbbb'
WHERE id = 'a5100000-0000-4000-8000-0000000000e1';
SELECT results_eq(
  $$SELECT s.stream_key_prefix, k.stream_key_prefix FROM public.ingest_sessions s
    JOIN public.ingest_stream_keys k ON k.id = s.key_id WHERE s.id = 'a5100000-0000-4000-8000-0000000000c1'$$,
  $$VALUES ('aaaaaaaa', 'bbbbbbbb')$$,
  'after a rotation the session still names the key it was opened with');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a5100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$UPDATE public.ingest_sessions SET stream_key_prefix = 'bbbbbbbb'$$,
  '42501', NULL, 'the owner cannot change which key a session was opened with');
SET LOCAL "request.jwt.claims" TO '{"sub":"a5100000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT stream_key_prefix FROM public.ingest_sessions', 'another user cannot read it');
RESET ROLE;

SELECT lives_ok($$DELETE FROM public.ingest_stream_keys WHERE id = 'a5100000-0000-4000-8000-0000000000e1'$$,
  'a key with a running session can be deleted');
SELECT is_empty($$SELECT 1 FROM public.ingest_sessions WHERE user_id = 'a5100000-0000-4000-8000-0000000000a1'$$,
  'and its sessions go with it, so the next check finds none');

SELECT * FROM finish();
ROLLBACK;
