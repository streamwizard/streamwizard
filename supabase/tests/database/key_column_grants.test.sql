-- Key tables (20270216100000): a signed-in session reads the columns that
-- describe a key; the key columns and the SRT passphrase are for the service role.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('71600000-0000-4000-8000-0000000000a1', 'sw-keycols-owner@test.local', '{"provider":"email"}', '{}'),
  ('71600000-0000-4000-8000-0000000000b1', 'sw-keycols-other@test.local', '{"provider":"email"}', '{}'),
  ('71600000-0000-4000-8000-0000000000c1', 'sw-keycols-admin@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('71600000-0000-4000-8000-0000000000c1', 'admin');

INSERT INTO public.ingest_stream_keys (id, user_id, label, stream_key_hash, stream_key_prefix) VALUES
  ('71600000-0000-4000-8000-0000000000a2', '71600000-0000-4000-8000-0000000000a1', 'Camera 1', repeat('c', 64), 'cccccccc');
INSERT INTO public.ingest_output_keys (id, user_id, key_id, label, output_key_ciphertext, output_key_iv, output_key_tag) VALUES
  ('71600000-0000-4000-8000-0000000000a3', '71600000-0000-4000-8000-0000000000a1', '71600000-0000-4000-8000-0000000000a2',
   'OBS', 'Y2lwaGVy', 'aXY=', 'dGFn');
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES
  ('71600000-0000-4000-8000-0000000000d1', 'sw-keycols-obs-node', 4);
INSERT INTO public.obs_node_api_keys (id, node_id, type, key_hash) VALUES
  ('71600000-0000-4000-8000-0000000000d2', '71600000-0000-4000-8000-0000000000d1', 'rest_api', repeat('d', 64));
INSERT INTO public.ingest_nodes (id, name) VALUES
  ('71600000-0000-4000-8000-0000000000e1', 'sw-keycols-ingest-node');
INSERT INTO public.ingest_node_api_keys (id, node_id, key_hash) VALUES
  ('71600000-0000-4000-8000-0000000000e2', '71600000-0000-4000-8000-0000000000e1', repeat('e', 64));

-- The exact columns a session may read, so a new column is a deliberate grant.
CREATE FUNCTION pg_temp.session_columns(tbl regclass) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(a.attname::text, ', ' ORDER BY a.attname::text)
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = tbl AND a.attnum > 0 AND NOT a.attisdropped
    AND has_column_privilege('authenticated', tbl, a.attnum, 'SELECT')
$$;
SELECT is(pg_temp.session_columns('public.ingest_stream_keys'),
  'created_at, id, is_active, label, last_used_at, stream_key_prefix, user_id',
  'a session may read these columns of ingest_stream_keys and no others');
SELECT is(pg_temp.session_columns('public.ingest_output_keys'),
  'created_at, id, is_active, key_id, label, last_used_at, user_id',
  'a session may read these columns of ingest_output_keys and no others');
SELECT is(pg_temp.session_columns('public.obs_node_api_keys'),
  'created_at, id, node_id, type',
  'a session may read these columns of obs_node_api_keys and no others');
SELECT is(pg_temp.session_columns('public.ingest_node_api_keys'),
  'created_at, id, node_id',
  'a session may read these columns of ingest_node_api_keys and no others');
SELECT is_empty(
  $$SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
      AND table_name IN ('ingest_stream_keys', 'ingest_output_keys', 'obs_node_api_keys', 'ingest_node_api_keys')$$,
  'anon and authenticated hold no table-wide privilege on the key tables');

-- Owner ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq(
  'SELECT label, stream_key_prefix, is_active FROM public.ingest_stream_keys',
  $$VALUES ('Camera 1', 'cccccccc', true)$$, 'the owner reads their ingest key''s label, prefix and state');
SELECT throws_ok('SELECT stream_key FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read the stream key column');
SELECT throws_ok('SELECT stream_key_hash FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read the stream key hash');
SELECT throws_ok('SELECT srt_passphrase_ciphertext FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read the encrypted SRT passphrase');
SELECT throws_ok('SELECT srt_passphrase_iv FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read the SRT passphrase iv');
SELECT throws_ok('SELECT srt_passphrase_tag FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read the SRT passphrase tag');
SELECT throws_ok('SELECT * FROM public.ingest_stream_keys', '42501', NULL,
  'the owner''s session cannot read whole ingest key rows');
SELECT throws_ok($$SELECT id FROM public.ingest_stream_keys WHERE stream_key_hash = repeat('c', 64)$$, '42501', NULL,
  'the owner''s session cannot filter on the stream key hash');

SELECT results_eq(
  'SELECT label, key_id FROM public.ingest_output_keys',
  $$VALUES ('OBS', '71600000-0000-4000-8000-0000000000a2'::uuid)$$, 'the owner reads their output key''s label and ingest key');
SELECT throws_ok('SELECT output_key FROM public.ingest_output_keys', '42501', NULL,
  'the owner''s session cannot read the output key column');
SELECT throws_ok('SELECT output_key_ciphertext FROM public.ingest_output_keys', '42501', NULL,
  'the owner''s session cannot read the encrypted output key');
SELECT throws_ok('SELECT output_key_iv FROM public.ingest_output_keys', '42501', NULL,
  'the owner''s session cannot read the output key iv');
SELECT throws_ok('SELECT output_key_tag FROM public.ingest_output_keys', '42501', NULL,
  'the owner''s session cannot read the output key tag');

SELECT is_empty('SELECT id FROM public.obs_node_api_keys', 'a user reads no OBS node keys');
SELECT is_empty('SELECT id FROM public.ingest_node_api_keys', 'a user reads no ingest node keys');

-- Another signed-in user -------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"71600000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';

SELECT is_empty('SELECT id FROM public.ingest_stream_keys', 'another user reads no ingest keys');
SELECT is_empty('SELECT id FROM public.ingest_output_keys', 'another user reads no output keys');

-- Admin with a TOTP-verified session --------------------------------------------
SELECT set_config('request.jwt.claims', format(
  '{"sub":"71600000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":%s}]}',
  floor(extract(epoch FROM now()))), true);

SELECT results_eq(
  $$SELECT node_id, type FROM public.obs_node_api_keys WHERE id = '71600000-0000-4000-8000-0000000000d2'$$,
  $$VALUES ('71600000-0000-4000-8000-0000000000d1'::uuid, 'rest_api')$$, 'an admin reads which OBS node a key belongs to');
SELECT throws_ok('SELECT key_hash FROM public.obs_node_api_keys', '42501', NULL,
  'an admin''s session cannot read OBS node key hashes');
SELECT throws_ok('SELECT key_ciphertext FROM public.obs_node_api_keys', '42501', NULL,
  'an admin''s session cannot read encrypted OBS node keys');
SELECT throws_ok('SELECT key_iv, key_tag FROM public.obs_node_api_keys', '42501', NULL,
  'an admin''s session cannot read the OBS node key iv and tag');
SELECT throws_ok('SELECT * FROM public.obs_node_api_keys', '42501', NULL,
  'an admin''s session cannot read whole OBS node key rows');

SELECT results_eq(
  $$SELECT node_id FROM public.ingest_node_api_keys WHERE id = '71600000-0000-4000-8000-0000000000e2'$$,
  ARRAY['71600000-0000-4000-8000-0000000000e1'::uuid], 'an admin reads which ingest node a key belongs to');
SELECT throws_ok('SELECT key_hash FROM public.ingest_node_api_keys', '42501', NULL,
  'an admin''s session cannot read ingest node key hashes');
SELECT throws_ok('SELECT key_ciphertext, key_iv, key_tag FROM public.ingest_node_api_keys', '42501', NULL,
  'an admin''s session cannot read encrypted ingest node keys');
RESET ROLE;

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT id FROM public.ingest_output_keys', '42501', NULL, 'anon reads no output keys');
SELECT throws_ok('SELECT id FROM public.obs_node_api_keys', '42501', NULL, 'anon reads no OBS node keys');
SELECT throws_ok('SELECT id FROM public.ingest_node_api_keys', '42501', NULL, 'anon reads no ingest node keys');
RESET ROLE;

-- The service role, which every key query runs as --------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq(
  $$SELECT id FROM public.ingest_stream_keys WHERE stream_key_hash = repeat('c', 64)$$,
  ARRAY['71600000-0000-4000-8000-0000000000a2'::uuid], 'the service role finds an ingest key by its hash');
SELECT results_eq(
  $$SELECT output_key_ciphertext, output_key_iv, output_key_tag FROM public.ingest_output_keys
    WHERE id = '71600000-0000-4000-8000-0000000000a3'$$,
  $$VALUES ('Y2lwaGVy', 'aXY=', 'dGFn')$$, 'the service role reads the encrypted output key');
SELECT results_eq(
  $$SELECT node_id FROM public.obs_node_api_keys WHERE key_hash = repeat('d', 64)$$,
  ARRAY['71600000-0000-4000-8000-0000000000d1'::uuid], 'the service role finds an OBS node by its key hash');
SELECT results_eq(
  $$SELECT node_id FROM public.ingest_node_api_keys WHERE key_hash = repeat('e', 64)$$,
  ARRAY['71600000-0000-4000-8000-0000000000e1'::uuid], 'the service role finds an ingest node by its key hash');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
