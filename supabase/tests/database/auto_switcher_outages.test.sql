-- obs_auto_switcher_outages (20270223100000): the service role keeps one row
-- per user, signed-in users can't reach it, and it goes with the account.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(7);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('83000000-0000-4000-8000-0000000000a1', 'sw830-a@test.local', '{"provider":"email"}', '{}');

SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.obs_auto_switcher_outages (user_id, since, camera)
    VALUES ('83000000-0000-4000-8000-0000000000a1', '2026-12-15T12:00:00Z', 'key-1')$$,
  'the service role stores an outage');
SELECT lives_ok(
  $$INSERT INTO public.obs_auto_switcher_outages (user_id, since, camera)
    VALUES ('83000000-0000-4000-8000-0000000000a1', '2026-12-15T13:00:00Z', 'key-2')
    ON CONFLICT (user_id) DO UPDATE SET since = excluded.since, camera = excluded.camera$$,
  'a new outage of the user replaces the old one');
SELECT results_eq(
  $$SELECT since, camera FROM public.obs_auto_switcher_outages WHERE user_id = '83000000-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('2026-12-15T13:00:00Z'::timestamptz, 'key-2'::text)$$,
  'one row per user');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_outages SET camera = ''$$,
  '23514', NULL, 'a camera is named');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"83000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$SELECT * FROM public.obs_auto_switcher_outages$$,
  '42501', NULL, 'the user cannot read it');
SELECT throws_ok(
  $$DELETE FROM public.obs_auto_switcher_outages$$,
  '42501', NULL, 'the user cannot change it');

RESET ROLE;
DELETE FROM auth.users WHERE id = '83000000-0000-4000-8000-0000000000a1';
SELECT is_empty(
  $$SELECT 1 FROM public.obs_auto_switcher_outages WHERE user_id = '83000000-0000-4000-8000-0000000000a1'$$,
  'it goes with the account');

SELECT * FROM finish();
ROLLBACK;
