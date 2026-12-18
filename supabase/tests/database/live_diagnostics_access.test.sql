-- StreamWizard Live diagnostics bundles (SWIRL-497, 20261218143738): only a
-- strong admin (admin role at aal2) reads the table and the bucket's
-- objects. The owner reads nothing, writes nothing; rest-api writes with the
-- service role. Deleting the user cascades the rows.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(18);

-- Fixtures (as postgres). handle_new_user creates the public.users rows.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('49700000-0000-4000-8000-0000000000a1', 'swirl497-admin@test.local', '{"provider":"email"}', '{}'),
  ('49700000-0000-4000-8000-0000000000b1', 'swirl497-user@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('49700000-0000-4000-8000-0000000000a1', 'admin');

INSERT INTO public.live_diagnostics (ref, user_id, app_version, device, android, includes_location, files, size_bytes)
  VALUES ('SWD-7K3M-Q9XA', '49700000-0000-4000-8000-0000000000b1', '1.4.0 (140) release', 'samsung SM-S928B', '15 (SDK 35)', false,
    '[{"name":"info.txt.gz","kind":"info","size_bytes":10,"from_ms":null,"to_ms":null}]', 10);
INSERT INTO storage.objects (bucket_id, name)
  VALUES ('live-diagnostics', '49700000-0000-4000-8000-0000000000b1/SWD-7K3M-Q9XA/info.txt.gz');

-- The table and bucket as the migration made them --------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.live_diagnostics'::regclass), 'RLS is on');
SELECT ok(NOT (SELECT public FROM storage.buckets WHERE id = 'live-diagnostics'), 'the bucket is private');
SELECT throws_ok(
  $$INSERT INTO public.live_diagnostics (ref, user_id, app_version, device, android) VALUES ('SWD-IIII-IIII', '49700000-0000-4000-8000-0000000000b1', 'a', 'b', 'c')$$,
  '23514', NULL, 'a ref outside Crockford base32 is refused');

-- The owner, a plain user at aal2 --------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"49700000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal2"}';

SELECT is_empty('SELECT 1 FROM public.live_diagnostics', 'the owner reads no rows, not even their own');
SELECT is_empty($$SELECT 1 FROM storage.objects WHERE bucket_id = 'live-diagnostics'$$, 'the owner reads no objects');
SELECT throws_ok(
  $$INSERT INTO public.live_diagnostics (ref, user_id, app_version, device, android) VALUES ('SWD-AAAA-AAAA', '49700000-0000-4000-8000-0000000000b1', 'a', 'b', 'c')$$,
  '42501', NULL, 'the owner cannot insert');
SELECT throws_ok($$DELETE FROM public.live_diagnostics$$, '42501', NULL, 'the owner cannot delete');
-- UPDATE, not DELETE: newer storage versions refuse any direct DELETE on storage.objects.
SELECT is_empty(
  $$WITH u AS (UPDATE storage.objects SET name = 'x' WHERE bucket_id = 'live-diagnostics' RETURNING 1) SELECT * FROM u$$,
  'the owner changes no objects');

-- Admin with a plain session (aal1) ------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"49700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT is_empty('SELECT 1 FROM public.live_diagnostics', 'aal1 admin reads no rows');
SELECT is_empty($$SELECT 1 FROM storage.objects WHERE bucket_id = 'live-diagnostics'$$, 'aal1 admin reads no objects');

-- Admin with a TOTP-verified session (aal2) ----------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"49700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}';

SELECT results_eq($$SELECT ref FROM public.live_diagnostics$$, ARRAY['SWD-7K3M-Q9XA'], 'aal2 admin reads the bundle');
SELECT results_eq($$SELECT name FROM storage.objects WHERE bucket_id = 'live-diagnostics'$$,
  ARRAY['49700000-0000-4000-8000-0000000000b1/SWD-7K3M-Q9XA/info.txt.gz'], 'aal2 admin reads the object');
SELECT throws_ok($$DELETE FROM public.live_diagnostics$$, '42501', NULL, 'aal2 admin cannot delete rows either');
SELECT is_empty(
  $$WITH u AS (UPDATE storage.objects SET name = 'x' WHERE bucket_id = 'live-diagnostics' RETURNING 1) SELECT * FROM u$$,
  'aal2 admin changes no objects');

-- Anonymous ------------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.live_diagnostics', '42501', NULL, 'anon cannot read the table');
SELECT is_empty($$SELECT 1 FROM storage.objects WHERE bucket_id = 'live-diagnostics'$$, 'anon reads no objects');

-- Deleting the user cascades the rows -----------------------------------------------
RESET ROLE;
DELETE FROM auth.users WHERE id = '49700000-0000-4000-8000-0000000000b1';
SELECT is_empty($$SELECT 1 FROM public.live_diagnostics WHERE ref = 'SWD-7K3M-Q9XA'$$, 'the rows go with the user');
SELECT ok(EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'live-diagnostics'),
  'the objects stay for rest-api to remove (account deletion, retention sweep)');

SELECT * FROM finish();
ROLLBACK;
