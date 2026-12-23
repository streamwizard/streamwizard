-- Auto switcher configs (20270107100000, 20270107100100): a signed-in user
-- needs a Cloud OBS plan that may start things to write their row, releasing a
-- hold always works, the service role is not checked, and the size limits hold.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(31);

-- Fixtures (as postgres): a = active plan, b = no plan, c = past_due,
-- d = active on another product, e = active but the period is over,
-- f = trialing.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a5c00000-0000-4000-8000-0000000000a1', 'asw-plan-a@test.local', '{"provider":"email"}', '{}'),
  ('a5c00000-0000-4000-8000-0000000000b1', 'asw-plan-b@test.local', '{"provider":"email"}', '{}'),
  ('a5c00000-0000-4000-8000-0000000000c1', 'asw-plan-c@test.local', '{"provider":"email"}', '{}'),
  ('a5c00000-0000-4000-8000-0000000000d1', 'asw-plan-d@test.local', '{"provider":"email"}', '{}'),
  ('a5c00000-0000-4000-8000-0000000000e1', 'asw-plan-e@test.local', '{"provider":"email"}', '{}'),
  ('a5c00000-0000-4000-8000-0000000000f1', 'asw-plan-f@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.products (id, name) VALUES ('asw_other_product', 'Another product');
INSERT INTO public.plans (id, product_id, name) VALUES
  ('asw_cloud_obs_plan', 'cloud_obs', 'Test Cloud OBS plan'),
  ('asw_other_plan', 'asw_other_product', 'Test other plan');
INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end) VALUES
  ('a5c00000-0000-4000-8000-0000000000a1', 'asw_cloud_obs_plan', 'active', NULL),
  ('a5c00000-0000-4000-8000-0000000000c1', 'asw_cloud_obs_plan', 'past_due', NULL),
  ('a5c00000-0000-4000-8000-0000000000d1', 'asw_other_plan', 'active', NULL),
  ('a5c00000-0000-4000-8000-0000000000e1', 'asw_cloud_obs_plan', 'active', now() - interval '1 day'),
  ('a5c00000-0000-4000-8000-0000000000f1', 'asw_cloud_obs_plan', 'trialing', now() + interval '7 days');
-- Rows from before the plan ended (b, c), with a hold on.
INSERT INTO public.obs_auto_switcher_configs (user_id, enabled, override_scene_uuid, override_scene_name, override_expires_at) VALUES
  ('a5c00000-0000-4000-8000-0000000000b1', true, 'scene-1', 'BRB', now() + interval '1 hour'),
  ('a5c00000-0000-4000-8000-0000000000c1', true, 'scene-1', 'BRB', NULL);

SELECT ok(NOT has_function_privilege('authenticated', 'public.enforce_auto_switcher_plan()', 'EXECUTE'),
  'users cannot call the trigger function');
SELECT ok(NOT has_function_privilege('anon', 'public.enforce_auto_switcher_plan()', 'EXECUTE'),
  'anon cannot call the trigger function');

-- Active plan ----------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id, enabled) VALUES ('a5c00000-0000-4000-8000-0000000000a1', true)$$,
  'a user with an active plan creates their config');
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET preset = 'city', chat_template_offline = 'Back soon', override_scene_uuid = 'scene-2', override_scene_name = 'Hold'$$,
  'a user with an active plan changes it and sets a hold');
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('a5c00000-0000-4000-8000-0000000000b1')$$,
  '42501', NULL, 'a plan does not let a user write another user''s row');

-- Trialing -------------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000f1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id, enabled) VALUES ('a5c00000-0000-4000-8000-0000000000f1', true)$$,
  'a trialing user creates their config');

-- No plan --------------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET preset = 'city'$$,
  '42501', 'auto switcher settings need an active Cloud OBS plan', 'without a plan the settings cannot be changed');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET override_scene_uuid = 'scene-3'$$,
  '42501', NULL, 'without a plan a hold cannot be set or moved');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET override_scene_uuid = NULL, override_scene_name = NULL, override_expires_at = NULL, enabled = false$$,
  '42501', NULL, 'a release that also changes a setting is not a release');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET override_scene_uuid = NULL$$,
  '42501', NULL, 'clearing part of the hold is not a release');
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET override_scene_uuid = NULL, override_scene_name = NULL, override_expires_at = NULL$$,
  'without a plan the hold can still be released');
SELECT results_eq(
  $$SELECT enabled, override_scene_uuid, override_scene_name, override_expires_at FROM public.obs_auto_switcher_configs$$,
  $$VALUES (true, NULL::text, NULL::text, NULL::timestamptz)$$,
  'the release cleared the hold and nothing else');
SELECT lives_ok(
  $$DELETE FROM public.obs_auto_switcher_configs$$,
  'without a plan the user can still delete their config');
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id, enabled) VALUES ('a5c00000-0000-4000-8000-0000000000b1', true)$$,
  '42501', NULL, 'without a plan no config can be created');
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('a5c00000-0000-4000-8000-0000000000b1')$$,
  '42501', NULL, 'not even one that is switched off');

-- past_due: read-only ------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT count(*)::int FROM public.obs_auto_switcher_configs), 1, 'a past_due user still reads their config');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET enabled = false$$,
  '42501', NULL, 'a past_due user cannot change the settings');
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET override_scene_uuid = NULL, override_scene_name = NULL, override_expires_at = NULL$$,
  'a past_due user can release the hold');

-- A plan for another product, and a plan whose period is over ------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000d1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('a5c00000-0000-4000-8000-0000000000d1')$$,
  '42501', NULL, 'a plan for another product does not count');
SET LOCAL "request.jwt.claims" TO '{"sub":"a5c00000-0000-4000-8000-0000000000e1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('a5c00000-0000-4000-8000-0000000000e1')$$,
  '42501', NULL, 'a plan whose period is over does not count');

-- anon -----------------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id) VALUES ('a5c00000-0000-4000-8000-0000000000b1')$$,
  '42501', NULL, 'anon writes nothing');

-- Service role (rest-api, web-admin): checked in code, not here ---------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok(
  $$INSERT INTO public.obs_auto_switcher_configs (user_id, enabled) VALUES ('a5c00000-0000-4000-8000-0000000000b1', true)$$,
  'the service role writes a config for a user without a plan');
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs SET preset = 'remote', override_scene_uuid = 'scene-9'
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000b1'$$,
  'and changes it');

-- Size limits (they hold for every role) ----------------------------------------------
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET chat_template_degraded = repeat('é', 500), scene_offline_name = repeat('é', 500), override_scene_uuid = repeat('a', 500)
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '500 characters fit in a template, a name and an id, whatever their bytes');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET chat_template_offline = repeat('a', 501)
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'a chat template stops at 500 characters');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET scene_live_name = repeat('a', 501)
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'a scene name stops at 500 characters');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET pinned_stream_key_label = repeat('a', 501)
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'a key label stops at 500 characters');
SELECT lives_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET live_scenes = (SELECT jsonb_agg(jsonb_build_object('uuid', repeat(chr(1), 200), 'name', repeat(chr(1), 200))) FROM generate_series(1, 20))
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '20 live scenes of two 200-character strings fit, even at their longest as JSON text');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs
    SET live_scenes = jsonb_build_array(jsonb_build_object('uuid', 's1', 'name', repeat('a', 65536)))
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'live_scenes stops at 64 KB of JSON text');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET custom_settings = jsonb_build_object('note', repeat('a', 4096))
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'custom_settings stops at 4 KB of JSON text, however well it compresses');
SELECT throws_ok(
  $$UPDATE public.obs_auto_switcher_configs SET advanced_thresholds = jsonb_build_object('note', repeat('a', 4096))
    WHERE user_id = 'a5c00000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'advanced_thresholds stops at 4 KB of JSON text');

SELECT * FROM finish();
ROLLBACK;
