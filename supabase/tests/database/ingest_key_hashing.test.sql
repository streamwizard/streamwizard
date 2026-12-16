-- Ingest keys at rest (20261216210000): stream keys are kept as a SHA-256 hash
-- plus an 8-character prefix, filled by a trigger for any writer that still
-- sends a plaintext key; output keys may be stored encrypted only.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(10);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51600000-0000-4000-8000-0000000007a1', 'sw-hash-a@test.local', '{"provider":"email"}', '{}');

-- A writer that still sends the plaintext key (the previous deploy, dev scripts).
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('51600000-0000-4000-8000-0000000007a2', '51600000-0000-4000-8000-0000000007a1', 'abcdef0123456789-legacy');

SELECT is(
  (SELECT stream_key_hash FROM public.ingest_stream_keys WHERE id = '51600000-0000-4000-8000-0000000007a2'),
  encode(sha256(convert_to('abcdef0123456789-legacy', 'UTF8')), 'hex'),
  'a plaintext insert gets the hex SHA-256 of the key');
SELECT is(
  (SELECT stream_key_prefix FROM public.ingest_stream_keys WHERE id = '51600000-0000-4000-8000-0000000007a2'),
  'abcdef01', 'and its first 8 characters as the prefix');

UPDATE public.ingest_stream_keys SET stream_key = 'fedcba9876543210-rotated' WHERE id = '51600000-0000-4000-8000-0000000007a2';
SELECT is(
  (SELECT stream_key_hash FROM public.ingest_stream_keys WHERE id = '51600000-0000-4000-8000-0000000007a2'),
  encode(sha256(convert_to('fedcba9876543210-rotated', 'UTF8')), 'hex'),
  'rotating the plaintext key updates the hash');

-- The current code: hash and prefix only, no plaintext.
SELECT lives_ok(
  $$INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
    ('51600000-0000-4000-8000-0000000007a3', '51600000-0000-4000-8000-0000000007a1', repeat('a', 64), 'aaaaaaaa')$$,
  'a key can be stored as a hash alone');
SELECT throws_ok(
  $$INSERT INTO public.ingest_stream_keys (user_id, stream_key_hash, stream_key_prefix) VALUES
    ('51600000-0000-4000-8000-0000000007a1', 'not-a-hash', 'aaaaaaaa')$$,
  '23514', NULL, 'the hash must be 64 lowercase hex characters');
SELECT throws_ok(
  $$INSERT INTO public.ingest_stream_keys (user_id, stream_key_hash, stream_key_prefix) VALUES
    ('51600000-0000-4000-8000-0000000007a1', repeat('a', 64), 'aaaaaaaa')$$,
  '23505', NULL, 'two keys cannot share a hash');
SELECT throws_ok(
  $$INSERT INTO public.ingest_stream_keys (user_id, stream_key_prefix) VALUES
    ('51600000-0000-4000-8000-0000000007a1', 'aaaaaaaa')$$,
  '23502', NULL, 'a key without a hash or plaintext is refused');

-- Output keys.
SELECT lives_ok(
  $$INSERT INTO public.ingest_output_keys (user_id, key_id, output_key_ciphertext, output_key_iv, output_key_tag) VALUES
    ('51600000-0000-4000-8000-0000000007a1', '51600000-0000-4000-8000-0000000007a3', 'Y2lwaGVy', 'aXY=', 'dGFn')$$,
  'an output key can be stored encrypted only');
SELECT throws_ok(
  $$INSERT INTO public.ingest_output_keys (user_id, key_id, output_key_ciphertext) VALUES
    ('51600000-0000-4000-8000-0000000007a1', '51600000-0000-4000-8000-0000000007a3', 'Y2lwaGVy')$$,
  '23514', NULL, 'an output key needs either plaintext or ciphertext, iv and tag');

-- Signed-in users still can't write keys themselves (20261028130900).
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51600000-0000-4000-8000-0000000007a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$INSERT INTO public.ingest_stream_keys (user_id, stream_key_hash, stream_key_prefix) VALUES
    ('51600000-0000-4000-8000-0000000007a1', repeat('b', 64), 'bbbbbbbb')$$,
  '42501', NULL, 'the owner cannot mint a hashed key directly');

SELECT * FROM finish();
ROLLBACK;
