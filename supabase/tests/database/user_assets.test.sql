-- Media library rows are read-only for users (20261003120000); uploads reserve
-- quota through reserve_user_asset and are confirmed through
-- confirm_user_asset, both service role only (20261003120100, 20270213120000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(49);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('50900000-0000-4000-8000-0000000008a1', 'sw509-assets-a@test.local', '{"provider":"email"}', '{}'),
  ('50900000-0000-4000-8000-0000000008b1', 'sw509-assets-b@test.local', '{"provider":"email"}', '{}'),
  ('50900000-0000-4000-8000-0000000008c1', 'sw509-assets-c@test.local', '{"provider":"email"}', '{}');
-- A ready 600-byte asset: the usage trigger counts it.
INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status) VALUES
  ('50900000-0000-4000-8000-0000000008a2', '50900000-0000-4000-8000-0000000008a1', 'assets/sw509/a/one.png', 'one.png', 'image/png', 600, 'image', 'ready');

-- Grants on the reservation function ---------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)', 'EXECUTE'),
  'anon cannot execute reserve_user_asset');
SELECT ok(NOT has_function_privilege('authenticated', 'public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)', 'EXECUTE'),
  'authenticated cannot execute reserve_user_asset (it takes any user id and quota)');
SELECT ok(has_function_privilege('service_role', 'public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)', 'EXECUTE'),
  'the service role can execute reserve_user_asset');

SELECT ok(NOT has_function_privilege('anon', 'public.confirm_user_asset(uuid, uuid, bigint, timestamptz)', 'EXECUTE'),
  'anon cannot execute confirm_user_asset');
SELECT ok(NOT has_function_privilege('authenticated', 'public.confirm_user_asset(uuid, uuid, bigint, timestamptz)', 'EXECUTE'),
  'authenticated cannot execute confirm_user_asset (it takes any user id and quota)');
SELECT ok(has_function_privilege('service_role', 'public.confirm_user_asset(uuid, uuid, bigint, timestamptz)', 'EXECUTE'),
  'the service role can execute confirm_user_asset');
SELECT is(
  (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
   WHERE p.oid IN ('public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)'::regprocedure,
                   'public.confirm_user_asset(uuid, uuid, bigint, timestamptz)'::regprocedure)
     AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']),
  ARRAY['confirm_user_asset', 'reserve_user_asset'],
  'both run as definer with an empty search_path');

-- Quota behaviour (as the service role, like the upload action) ------------------
SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008a1'$$,
  ARRAY[600::bigint], 'a ready asset counts towards usage');
SELECT ok(public.reserve_user_asset('50900000-0000-4000-8000-0000000008a1', '50900000-0000-4000-8000-0000000008a3',
  'assets/sw509/a/two.png', 'two.png', 'image/png', 300, 'image', 1000, now() - interval '1 hour'),
  'a reservation that fits the quota is accepted');
SELECT results_eq($$SELECT status FROM public.user_assets WHERE id = '50900000-0000-4000-8000-0000000008a3'$$,
  ARRAY['pending'], 'the reservation is a pending row');
SELECT ok(NOT public.reserve_user_asset('50900000-0000-4000-8000-0000000008a1', '50900000-0000-4000-8000-0000000008a4',
  'assets/sw509/a/three.png', 'three.png', 'image/png', 200, 'image', 1000, now() - interval '1 hour'),
  'ready bytes plus live reservations over the quota are refused');
SELECT is_empty($$SELECT 1 FROM public.user_assets WHERE id = '50900000-0000-4000-8000-0000000008a4'$$,
  'a refused reservation writes nothing');
SELECT ok(public.reserve_user_asset('50900000-0000-4000-8000-0000000008a1', '50900000-0000-4000-8000-0000000008a5',
  'assets/sw509/a/four.png', 'four.png', 'image/png', 200, 'image', 1000, now() + interval '1 minute'),
  'reservations older than the cutoff no longer count');
SELECT ok(public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b2',
  'assets/sw509/b/one.png', 'one.png', 'image/png', 900, 'image', 1000, now() - interval '1 hour'),
  'quota is per user');

-- Input the reservation cannot check is refused, and writes nothing.
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/neg.png', 'neg.png', 'image/png', -500, 'image', 1000, now() - interval '1 hour')$$,
  '22023', NULL, 'a size below zero is refused');
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/zero.png', 'zero.png', 'image/png', 0, 'image', 1000, now() - interval '1 hour')$$,
  '22023', NULL, 'a size of zero is refused');
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/nullquota.png', 'nullquota.png', 'image/png', 50, 'image', NULL, now() - interval '1 hour')$$,
  '22004', NULL, 'a missing quota is refused');
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/negquota.png', 'negquota.png', 'image/png', 50, 'image', -1, now() - interval '1 hour')$$,
  '22023', NULL, 'a negative quota is refused');
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/nullcutoff.png', 'nullcutoff.png', 'image/png', 50, 'image', 1000, NULL)$$,
  '22004', NULL, 'a missing cutoff is refused');
SELECT throws_ok($$SELECT public.reserve_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008b3',
  'assets/sw509/b/nullsize.png', 'nullsize.png', 'image/png', NULL, 'image', 1000, now() - interval '1 hour')$$,
  '22004', NULL, 'a missing size is refused');
SELECT is_empty($$SELECT 1 FROM public.user_assets WHERE id = '50900000-0000-4000-8000-0000000008b3'$$,
  'a refused call writes nothing');
SELECT throws_ok(
  $$INSERT INTO public.user_assets (user_id, key, file_name, mime_type, kind) VALUES ('50900000-0000-4000-8000-0000000008b1', 'assets/sw509/b/nosize.png', 'nosize.png', 'image/png', 'image')$$,
  '23514', NULL, 'a row without a size is refused by the table itself');

-- Confirming an upload ---------------------------------------------------------
-- User C has a quota of 1000 and two uploads of 700: one reserved two hours
-- ago, one just now. The reservation window is one hour.
INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status, created_at) VALUES
  ('50900000-0000-4000-8000-0000000008c2', '50900000-0000-4000-8000-0000000008c1', 'assets/sw509/c/old.png', 'old.png', 'image/png', 700, 'image', 'pending', now() - interval '2 hours');
SELECT ok(public.reserve_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c3',
  'assets/sw509/c/new.png', 'new.png', 'image/png', 700, 'image', 1000, now() - interval '1 hour'),
  'a reservation that ran out no longer holds room, so a new upload fits');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c2', 1000, now() - interval '1 hour'),
  'no_room', 'an upload whose reservation ran out is not confirmed on top of a live reservation');
SELECT results_eq($$SELECT status FROM public.user_assets WHERE id = '50900000-0000-4000-8000-0000000008c2'$$,
  ARRAY['pending'], 'it stays pending');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c3', 1000, now() - interval '1 hour'),
  'ready', 'an upload inside its reservation window is confirmed');
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008c1'$$,
  ARRAY[700::bigint], 'and counts towards usage');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c2', 1000, now() - interval '1 hour'),
  'no_room', 'nor is it confirmed on top of ready bytes');
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008c1'$$,
  ARRAY[700::bigint], 'usage never passes the quota');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c2', 1400, now() - interval '1 hour'),
  'ready', 'an upload whose reservation ran out is confirmed when it still fits');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c2', 0, now() - interval '1 hour'),
  'ready', 'confirming a ready upload again changes nothing');
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008c1'$$,
  ARRAY[1400::bigint], 'each upload is counted once');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008c3', 1000, now() - interval '1 hour'),
  'missing', 'another user''s upload cannot be confirmed');
SELECT throws_ok($$SELECT public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c2', NULL, now())$$,
  '22004', NULL, 'confirming without a quota is refused');

-- C deletes a file whose upload link still works: the row goes back to pending
-- and its reservation ends with the link, here 15 minutes from now.
UPDATE public.user_assets SET status = 'pending', created_at = now() - interval '45 minutes'
  WHERE id = '50900000-0000-4000-8000-0000000008c3';
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008c1'$$,
  ARRAY[700::bigint], 'a deleted file no longer counts as used');
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008a1'$$,
  $$SELECT sum(size_bytes)::bigint FROM public.user_assets WHERE user_id = '50900000-0000-4000-8000-0000000008a1' AND status = 'ready'$$,
  'another account''s usage stays as it was');
SELECT ok(NOT public.reserve_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c4',
  'assets/sw509/c/more.png', 'more.png', 'image/png', 700, 'image', 1400, now() - interval '1 hour'),
  'while its link works its room is not given away');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c3', 1400, now() - interval '1 hour'),
  'ready', 'uploading it again with the same link brings it back');
SELECT results_eq($$SELECT used_bytes FROM public.user_storage_usage WHERE user_id = '50900000-0000-4000-8000-0000000008c1'$$,
  ARRAY[1400::bigint], 'counted, like before');
UPDATE public.user_assets SET status = 'pending', created_at = now() - interval '45 minutes'
  WHERE id = '50900000-0000-4000-8000-0000000008c3';
SELECT ok(public.reserve_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c4',
  'assets/sw509/c/more.png', 'more.png', 'image/png', 700, 'image', 1400, now() - interval '44 minutes'),
  'once the link is dead the room is free');
SELECT is(public.confirm_user_asset('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008c3', 1400, now() - interval '44 minutes'),
  'no_room', 'and the old upload no longer comes back on top of it');
RESET ROLE;

-- Owner ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000008a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT count(*)::int FROM public.user_assets', ARRAY[3], 'the owner reads their own assets');
SELECT throws_ok($$UPDATE public.user_assets SET size_bytes = 0$$,
  '42501', NULL, 'the owner cannot shrink an asset to dodge the quota');
SELECT throws_ok($$UPDATE public.user_assets SET key = 'assets/sw509/b/one.png'$$,
  '42501', NULL, 'the owner cannot point an asset at another object');
SELECT throws_ok(
  $$INSERT INTO public.user_assets (user_id, key, file_name, mime_type, size_bytes, kind) VALUES ('50900000-0000-4000-8000-0000000008a1', 'assets/sw509/a/x.png', 'x.png', 'image/png', 1, 'image')$$,
  '42501', NULL, 'the owner cannot insert assets directly');
SELECT throws_ok($$DELETE FROM public.user_assets$$, '42501', NULL, 'the owner cannot delete asset rows directly');
SELECT throws_ok($$UPDATE public.user_storage_usage SET used_bytes = 0$$,
  '42501', NULL, 'the owner cannot reset their storage usage');

-- Another signed-in user -------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000008b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.user_assets WHERE user_id = '50900000-0000-4000-8000-0000000008a1'$$,
  'another user cannot read A''s assets');
RESET ROLE;

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.user_assets', '42501', NULL, 'anon reads no assets');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
