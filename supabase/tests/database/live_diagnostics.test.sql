-- Diagnostics bundles of the StreamWizard Live app (20270227110000): only staff
-- with an authenticator code from the last 12 hours read the table and the
-- files in the bucket. The owner reads and writes nothing, only the service role
-- writes, and deleting the account's data takes the rows with it.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(32);

-- Fixtures (as postgres). handle_new_user creates the public.users rows.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('d1a60000-0000-4000-8000-0000000000a1', 'live-diag-admin@test.local', '{"provider":"email"}', '{}'),
  ('d1a60000-0000-4000-8000-0000000000b1', 'live-diag-b@test.local', '{"provider":"email"}', '{}'),
  ('d1a60000-0000-4000-8000-0000000000c1', 'live-diag-c@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('d1a60000-0000-4000-8000-0000000000a1', 'admin');

CREATE FUNCTION pg_temp.signed_in(p_user text, p_aal text DEFAULT 'aal2', p_code_age interval DEFAULT '1 minute')
RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal,
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', floor(extract(epoch FROM now() - p_code_age)))))::text, true);
$$;
-- This test's bundles and files only: the database it runs in may hold others.
CREATE FUNCTION pg_temp.refs() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT ref FROM public.live_diagnostics WHERE user_id::text LIKE 'd1a60000-%' ORDER BY ref
$$;
CREATE FUNCTION pg_temp.paths() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT name FROM storage.objects WHERE bucket_id = 'live-diagnostics' AND name LIKE 'd1a60000-%' ORDER BY name
$$;
-- Adds a bundle of user B, with one column set to the given SQL value.
CREATE FUNCTION pg_temp.add(p_column text, p_value text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v jsonb := jsonb_build_object('ref', '''SWD-TEST-0001''', 'user_id', '''d1a60000-0000-4000-8000-0000000000b1''',
    'app_version', '''1''', 'device', '''d''', 'android', '''15''') || jsonb_build_object(p_column, p_value);
BEGIN
  EXECUTE format('INSERT INTO public.live_diagnostics (%s) VALUES (%s)',
    (SELECT string_agg(quote_ident(key), ', ' ORDER BY key) FROM jsonb_each_text(v)),
    (SELECT string_agg(value, ', ' ORDER BY key) FROM jsonb_each_text(v)));
END;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO anon, authenticated, service_role;

-- What the migration made ---------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.live_diagnostics'::regclass), 'the table has row-level security on');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass), 'storage.objects has row-level security on');
SELECT results_eq($$SELECT public, file_size_limit FROM storage.buckets WHERE id = 'live-diagnostics'$$,
  $$VALUES (false, 26214400::bigint)$$, 'the bucket is private and takes files of 25 MiB at most');

-- The service role writes ---------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.live_diagnostics (ref, user_id, app_version, device, android, files, size_bytes) VALUES
    ('SWD-7K3M-Q9XA', 'd1a60000-0000-4000-8000-0000000000b1', '1.4.0 (140) release', 'samsung SM-S928B', '15 (SDK 35)',
      '[{"name":"info.txt.gz","kind":"info","size_bytes":10,"from_ms":null,"to_ms":null}]', 10),
    ('SWD-8K3M-Q9XA', 'd1a60000-0000-4000-8000-0000000000c1', '1.4.0 (140) release', 'Google Pixel 9', '16 (SDK 36)',
      '[{"name":"info.txt.gz","kind":"info","size_bytes":10,"from_ms":null,"to_ms":null}]', 10)$$,
  'the service role stores bundles');
SELECT results_eq($$SELECT DISTINCT expires_at - created_at FROM public.live_diagnostics WHERE ref IN ('SWD-7K3M-Q9XA', 'SWD-8K3M-Q9XA')$$,
  $$VALUES (interval '30 days')$$, 'a bundle expires after 30 days');
RESET ROLE;
INSERT INTO storage.objects (bucket_id, name) VALUES
  ('live-diagnostics', 'd1a60000-0000-4000-8000-0000000000b1/SWD-7K3M-Q9XA/info.txt.gz'),
  ('live-diagnostics', 'd1a60000-0000-4000-8000-0000000000c1/SWD-8K3M-Q9XA/info.txt.gz');

-- What a row may hold -------------------------------------------------------------
SELECT throws_ok($$SELECT pg_temp.add('ref', '''SWD-IIII-IIII''')$$, '23514', NULL, 'a reference id has no I, L, O or U');
SELECT throws_ok($$SELECT pg_temp.add('ref', '''SWD-7K3M-Q9XA''')$$, '23505', NULL, 'a reference id is used once');
SELECT throws_ok($$SELECT pg_temp.add('note', 'repeat(''n'', 501)')$$, '23514', NULL, 'a note has 500 characters at most');
SELECT throws_ok($$SELECT pg_temp.add('files', '''{}''')$$, '23514', NULL, 'the file list is a list');
SELECT throws_ok($$SELECT pg_temp.add('files', '(SELECT jsonb_agg(n) FROM generate_series(1, 21) n)')$$, '23514', NULL, 'of 20 files at most');
SELECT throws_ok($$SELECT pg_temp.add('files', 'jsonb_build_array(repeat(''f'', 9000))')$$, '23514', NULL, 'and of 8 KB at most');

-- The owner, also with an authenticator code --------------------------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.signed_in('d1a60000-0000-4000-8000-0000000000b1');
SELECT is_empty('SELECT pg_temp.refs()', 'the owner reads no bundles, not even their own');
SELECT is_empty('SELECT pg_temp.paths()', 'the owner reads no files');
SELECT throws_ok($$SELECT pg_temp.add('note', '''x''')$$, '42501', NULL, 'the owner can''t add a bundle');
SELECT throws_ok('UPDATE public.live_diagnostics SET note = NULL', '42501', NULL, 'the owner can''t change one');
SELECT throws_ok('DELETE FROM public.live_diagnostics', '42501', NULL, 'the owner can''t delete one');
SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name) VALUES ('live-diagnostics', 'd1a60000-0000-4000-8000-0000000000b1/SWD-7K3M-Q9XA/more.txt.gz')$$,
  '42501', NULL, 'the owner can''t add a file');
-- UPDATE for the files: Supabase refuses a direct DELETE on storage.objects for every role.
SELECT is_empty(
  $$WITH u AS (UPDATE storage.objects SET name = 'x' WHERE bucket_id = 'live-diagnostics' RETURNING 1) SELECT * FROM u$$,
  'the owner changes no files');

-- An admin without a recent authenticator code -------------------------------------
SELECT pg_temp.signed_in('d1a60000-0000-4000-8000-0000000000a1', 'aal1');
SELECT is_empty('SELECT pg_temp.refs()', 'an admin without a code reads no bundles');
SELECT is_empty('SELECT pg_temp.paths()', 'an admin without a code reads no files');
SELECT pg_temp.signed_in('d1a60000-0000-4000-8000-0000000000a1', 'aal2', '13 hours');
SELECT is_empty('SELECT pg_temp.refs()', 'an admin whose code is 13 hours old reads no bundles');
SELECT is_empty('SELECT pg_temp.paths()', 'an admin whose code is 13 hours old reads no files');

-- An admin with one ----------------------------------------------------------------
SELECT pg_temp.signed_in('d1a60000-0000-4000-8000-0000000000a1');
SELECT results_eq('SELECT pg_temp.refs()', ARRAY['SWD-7K3M-Q9XA', 'SWD-8K3M-Q9XA'], 'an admin reads every bundle');
SELECT results_eq('SELECT pg_temp.paths()',
  ARRAY['d1a60000-0000-4000-8000-0000000000b1/SWD-7K3M-Q9XA/info.txt.gz', 'd1a60000-0000-4000-8000-0000000000c1/SWD-8K3M-Q9XA/info.txt.gz'],
  'and every file');
SELECT throws_ok('DELETE FROM public.live_diagnostics', '42501', NULL, 'an admin can''t delete a bundle either');
SELECT throws_ok('UPDATE public.live_diagnostics SET note = NULL', '42501', NULL, 'or change one');
SELECT is_empty(
  $$WITH u AS (UPDATE storage.objects SET name = 'x' WHERE bucket_id = 'live-diagnostics' RETURNING 1) SELECT * FROM u$$,
  'or change a file');
RESET ROLE;

-- Signed out -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.live_diagnostics', '42501', NULL, 'a visitor can''t read the table');
SELECT is_empty('SELECT pg_temp.paths()', 'a visitor reads no files');
RESET ROLE;

-- An account deletion ----------------------------------------------------------------
SELECT public.delete_user_data_by_user_id('d1a60000-0000-4000-8000-0000000000b1');
SELECT results_eq('SELECT pg_temp.refs()', ARRAY['SWD-8K3M-Q9XA'], 'the bundles go with the account''s data, another user''s stay');
SELECT results_eq('SELECT count(*)::int FROM pg_temp.paths()', ARRAY[2], 'the files stay for the app to remove');
DELETE FROM auth.users WHERE id = 'd1a60000-0000-4000-8000-0000000000c1';
SELECT is_empty('SELECT pg_temp.refs()', 'and they go with the sign-in account');

SELECT * FROM finish();
ROLLBACK;
