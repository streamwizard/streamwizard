-- The random suffix of a new overlay slug comes from the database
-- (20270101100000): a scene created by its owner keeps the name part it sent,
-- and a slug that was reset or deleted is not handed out again.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

-- Fixtures (as postgres): A owns two scenes, B owns none yet.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('27010000-0000-4000-8000-0000000001a1', 'slugs-a@test.local', '{"provider":"email"}', '{}'),
  ('27010000-0000-4000-8000-0000000001b1', 'slugs-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('27010000-0000-4000-8000-0000000001a2', '27010000-0000-4000-8000-0000000001a1', 'Main', 'slugs-main-aaaaaaaaaaaaaaaa'),
  ('27010000-0000-4000-8000-0000000001a3', '27010000-0000-4000-8000-0000000001a1', 'Old', 'slugs-old-bbbbbbbbbbbbbbbb');

-- A new scene ------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"27010000-0000-4000-8000-0000000001b1","role":"authenticated","aal":"aal1"}';

SELECT results_eq(
  $$WITH created AS (
      INSERT INTO public.overlay_scenes (user_id, name, slug)
      VALUES ('27010000-0000-4000-8000-0000000001b1', 'First', 'slugs-new-cccccccccccccccc')
      RETURNING slug)
    SELECT slug ~ '^slugs-new-[a-z0-9]{16}$' AND slug <> 'slugs-new-cccccccccccccccc' FROM created$$,
  ARRAY[true], 'a new scene keeps its name part and comes back with a suffix from the database');
SELECT lives_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'Second', 'slugs-new-cccccccccccccccc')$$,
  'sending the same slug again makes another scene');
SELECT results_eq(
  $$SELECT count(DISTINCT slug)::int FROM public.overlay_scenes WHERE name IN ('First', 'Second')$$,
  ARRAY[2], 'the two scenes get different slugs');
SELECT throws_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'x', 'slugs-vanity')$$,
  '23514', NULL, 'a slug without the suffix shape is still refused');
SELECT throws_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'x', 'slugs-new-CCCCCCCCCCCCCCCC')$$,
  '23514', NULL, 'an upper-case suffix is not the suffix shape');

-- A slug another overlay uses --------------------------------------------------
SELECT lives_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'Same as A', 'slugs-main-aaaaaaaaaaaaaaaa')$$,
  'sending a slug another overlay uses makes a scene with its own slug');
RESET ROLE;
SELECT results_eq(
  $$SELECT user_id::text FROM public.overlay_scenes WHERE slug = 'slugs-main-aaaaaaaaaaaaaaaa'$$,
  ARRAY['27010000-0000-4000-8000-0000000001a1'], 'the slug in use still belongs to its overlay alone');

-- A slug that was reset --------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq(
  $$WITH reset AS (
      UPDATE public.overlay_scenes SET slug = 'slugs-main-dddddddddddddddd'
      WHERE id = '27010000-0000-4000-8000-0000000001a2' RETURNING slug)
    SELECT slug FROM reset$$,
  ARRAY['slugs-main-dddddddddddddddd'], 'the service role resets a slug to the value it chose');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"27010000-0000-4000-8000-0000000001b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'After reset', 'slugs-main-aaaaaaaaaaaaaaaa')$$,
  'sending a slug that was reset makes a scene');
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM public.overlay_scenes WHERE slug = 'slugs-main-aaaaaaaaaaaaaaaa'), 0,
  'no overlay answers on the slug that was reset');

-- A slug whose overlay was deleted ---------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"27010000-0000-4000-8000-0000000001a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq(
  $$WITH gone AS (DELETE FROM public.overlay_scenes WHERE id = '27010000-0000-4000-8000-0000000001a3' RETURNING id)
    SELECT count(*)::int FROM gone$$,
  ARRAY[1], 'the owner deletes their overlay');
SET LOCAL "request.jwt.claims" TO '{"sub":"27010000-0000-4000-8000-0000000001b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'After delete', 'slugs-old-bbbbbbbbbbbbbbbb')$$,
  'sending the slug of a deleted overlay makes a scene');
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM public.overlay_scenes WHERE slug = 'slugs-old-bbbbbbbbbbbbbbbb'), 0,
  'no overlay answers on the slug of the deleted overlay');

-- Other roles ------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq(
  $$WITH created AS (
      INSERT INTO public.overlay_scenes (user_id, name, slug)
      VALUES ('27010000-0000-4000-8000-0000000001a1', 'Server', 'slugs-server-eeeeeeeeeeeeeeee')
      RETURNING slug)
    SELECT slug FROM created$$,
  ARRAY['slugs-server-eeeeeeeeeeeeeeee'], 'a scene the service role creates keeps the slug it was given');
RESET ROLE;

SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok(
  $$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('27010000-0000-4000-8000-0000000001b1', 'anon', 'slugs-anon-ffffffffffffffff')$$,
  '42501', NULL, 'anon cannot create scenes');
RESET ROLE;

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.overlay_scenes_check_new_slug()', 'EXECUTE'),
  'authenticated cannot call the slug trigger function');
SELECT ok(
  NOT has_function_privilege('anon', 'public.overlay_scenes_check_new_slug()', 'EXECUTE'),
  'anon cannot call the slug trigger function');

SELECT * FROM finish();
ROLLBACK;
