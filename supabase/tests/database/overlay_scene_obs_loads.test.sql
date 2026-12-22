-- OBS load records belong to the scene owner, read-only; only the service role
-- writes them (20261215130000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(9);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51500000-0000-4000-8000-0000000004a1', 'obsload-a@test.local', '{"provider":"email"}', '{}'),
  ('51500000-0000-4000-8000-0000000004b1', 'obsload-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('51500000-0000-4000-8000-0000000004a2', '51500000-0000-4000-8000-0000000004a1', 'A scene', 'obsload-a-aaaaaaaaaaaaaaaa'),
  ('51500000-0000-4000-8000-0000000004b2', '51500000-0000-4000-8000-0000000004b1', 'B scene', 'obsload-b-bbbbbbbbbbbbbbbb');

-- Service role writes ------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.overlay_scene_obs_loads (scene_id) VALUES
    ('51500000-0000-4000-8000-0000000004a2'), ('51500000-0000-4000-8000-0000000004b2')$$,
  'the service role records an OBS load');
RESET ROLE;

-- Owner --------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51500000-0000-4000-8000-0000000004a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT scene_id FROM public.overlay_scene_obs_loads',
  ARRAY['51500000-0000-4000-8000-0000000004a2'::uuid], 'the owner reads only the loads of their own scenes');
SELECT throws_ok(
  $$INSERT INTO public.overlay_scene_obs_loads (scene_id) VALUES ('51500000-0000-4000-8000-0000000004a2')
    ON CONFLICT (scene_id) DO UPDATE SET last_loaded_at = now()$$,
  '42501', NULL, 'the owner cannot record a load');
SELECT throws_ok(
  $$UPDATE public.overlay_scene_obs_loads SET last_loaded_at = now()$$,
  '42501', NULL, 'the owner cannot change a load');
SELECT throws_ok(
  $$DELETE FROM public.overlay_scene_obs_loads$$,
  '42501', NULL, 'the owner cannot delete a load');

-- Another signed-in user ---------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51500000-0000-4000-8000-0000000004b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty(
  $$SELECT 1 FROM public.overlay_scene_obs_loads WHERE scene_id = '51500000-0000-4000-8000-0000000004a2'$$,
  'another user cannot read the owner''s loads');
RESET ROLE;

-- Visitors -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.overlay_scene_obs_loads', '42501', NULL, 'anon cannot read loads');
RESET ROLE;

-- Deleting the scene deletes its record --------------------------------------------
DELETE FROM public.overlay_scenes WHERE id = '51500000-0000-4000-8000-0000000004a2';
SELECT is_empty(
  $$SELECT 1 FROM public.overlay_scene_obs_loads WHERE scene_id = '51500000-0000-4000-8000-0000000004a2'$$,
  'a deleted scene takes its load record with it');
SELECT isnt_empty(
  $$SELECT 1 FROM public.overlay_scene_obs_loads WHERE scene_id = '51500000-0000-4000-8000-0000000004b2'$$,
  'other scenes keep theirs');

SELECT * FROM finish();
ROLLBACK;
