-- New auto switcher columns (20261222150000): the owner writes them through
-- the existing policies, the pin only takes the owner's own key and is
-- cleared when the key is deleted, and the checks hold.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(12);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('48600000-0000-4000-8000-0000000000a1', 'swirl486-a@test.local', '{"provider":"email"}', '{}'),
  ('48600000-0000-4000-8000-0000000000b1', 'swirl486-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix, label) VALUES
  ('48600000-0000-4000-8000-0000000000a2', '48600000-0000-4000-8000-0000000000a1', encode(sha256('swirl486-key-a'), 'hex'), 'swirl486', 'Cam A'),
  ('48600000-0000-4000-8000-0000000000b2', '48600000-0000-4000-8000-0000000000b1', encode(sha256('swirl486-key-b'), 'hex'), 'swirl486', 'Cam B');
INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('48600000-0000-4000-8000-0000000000a1');
-- The owner holds a Cloud OBS plan: a signed-in user needs one to write the row (20270107100000).
INSERT INTO public.plans (id, product_id, name) VALUES ('swirl486_plan', 'cloud_obs', 'SWIRL-486 plan');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('48600000-0000-4000-8000-0000000000a1', 'swirl486_plan', 'active');

SELECT results_eq(
  $$SELECT preset, custom_settings, live_scenes, pinned_stream_key_id FROM public.obs_auto_switcher_configs WHERE user_id = '48600000-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('move'::text, NULL::jsonb, '[]'::jsonb, NULL::uuid)$$,
  'a new row starts on move with no custom values, scenes or pin');

-- Owner ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"48600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET preset = 'custom', custom_settings = '{"min_fps": 30}',
        live_scenes = '[{"uuid": "s1", "name": "Live"}]',
        pinned_stream_key_id = '48600000-0000-4000-8000-0000000000a2'$$,
  'the owner sets the new columns and pins their own key');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET pinned_stream_key_id = '48600000-0000-4000-8000-0000000000b2'$$,
  '23503', NULL, 'the owner cannot pin another user''s key');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET preset = 'balanced'$$,
  '23514', NULL, 'preset takes only the new names');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET live_scenes = '{"uuid": "s1"}'$$,
  '23514', NULL, 'live_scenes is a list');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET live_scenes = (SELECT jsonb_agg(jsonb_build_object('uuid', 's' || i)) FROM generate_series(1, 21) i)$$,
  '23514', NULL, 'live_scenes holds at most 20 scenes');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET custom_settings = '[1]'$$,
  '23514', NULL, 'custom_settings is an object');
SELECT throws_ok(
  $$SELECT public.auto_switcher_legacy_config('simple', 'fast', NULL, NULL, NULL)$$,
  '42501', NULL, 'users cannot call the conversion function');

-- Another user -------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"48600000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.obs_auto_switcher_configs$$, 'another user does not see the config');
UPDATE public.obs_auto_switcher_configs SET preset = 'remote';

RESET ROLE;
SELECT is((SELECT preset FROM public.obs_auto_switcher_configs WHERE user_id = '48600000-0000-4000-8000-0000000000a1'), 'custom', 'another user cannot change it');

-- Deleting the pinned key ------------------------------------------------------------
DELETE FROM public.ingest_stream_keys WHERE id = '48600000-0000-4000-8000-0000000000a2';
SELECT results_eq(
  $$SELECT user_id, pinned_stream_key_id, preset FROM public.obs_auto_switcher_configs WHERE user_id = '48600000-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('48600000-0000-4000-8000-0000000000a1'::uuid, NULL::uuid, 'custom'::text)$$,
  'deleting the pinned key clears only the pin');

SELECT is(
  (SELECT has_function_privilege('anon', 'public.auto_switcher_legacy_config(text, text, jsonb, text, text)', 'EXECUTE')),
  false, 'anon cannot call the conversion function');

SELECT * FROM finish();
ROLLBACK;
