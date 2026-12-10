-- Sign-up triggers fail visibly, Twitch sign-in repairs and refreshes the
-- account, users copies follow their source (20261208231500, SW-539).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

-- Sign-up with no email ---------------------------------------------------------
SELECT lives_ok($$INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53900000-0000-4000-8000-000000000001', NULL, '{"provider":"twitch"}',
   '{"provider_id":"9539000001","nickname":"Sw539_NoMail","name":"sw539_nomail","email":"twitch-copy@test.local"}')$$,
  'a Twitch sign-up without an email succeeds');
SELECT results_eq($$SELECT email IS NULL, name FROM public.users WHERE id = '53900000-0000-4000-8000-000000000001'$$,
  $$VALUES (true, 'Sw539_NoMail')$$, 'it gets a users row with no email and the Twitch display name');
SELECT results_eq($$SELECT twitch_user_id FROM public.integrations_twitch WHERE user_id = '53900000-0000-4000-8000-000000000001'$$,
  ARRAY['9539000001'], 'and its Twitch integration');

-- A sign-up that can't be completed is refused, not half-made --------------------
SELECT throws_ok($$INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53900000-0000-4000-8000-000000000002', 'sw539-broken@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9539000002"}')$$,
  '23502', NULL, 'a Twitch sign-up whose integration row fails is refused');
SELECT is_empty($$SELECT 1 FROM public.users WHERE id = '53900000-0000-4000-8000-000000000002'$$,
  'and leaves no users row');

-- Duplicate Twitch id: sign-up gets in, no integration, staff event --------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53900000-0000-4000-8000-000000000003', 'sw539-copy@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9539000001","nickname":"sw539_copycat"}');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE user_id = '53900000-0000-4000-8000-000000000003'$$,
  'a sign-up with a taken Twitch id gets no Twitch integration');
SELECT results_eq($$SELECT payload->>'existing_user_id' FROM public.platform_events
    WHERE event_type = 'user.twitch_conflict' AND subject_user_id = '53900000-0000-4000-8000-000000000003'$$,
  ARRAY['53900000-0000-4000-8000-000000000001'], 'the conflict is logged for staff');

-- Twitch sign-in: rename ---------------------------------------------------------
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9539000001', '53900000-0000-4000-8000-000000000001',
   '{"provider_id":"9539000001","nickname":"Sw539_NoMail","avatar_url":"https://img.test/a.png"}', 'twitch'),
  ('9539000001-copy', '53900000-0000-4000-8000-000000000003',
   '{"provider_id":"9539000001","nickname":"sw539_copycat"}', 'twitch');

UPDATE auth.identities
SET identity_data = '{"provider_id":"9539000001","nickname":"Sw539_Renamed","avatar_url":"https://img.test/b.png","email":"twitch-copy@test.local"}'
WHERE user_id = '53900000-0000-4000-8000-000000000001';
SELECT results_eq($$SELECT twitch_username, profile_image_url FROM public.integrations_twitch
    WHERE user_id = '53900000-0000-4000-8000-000000000001'$$,
  $$VALUES ('Sw539_Renamed'::text, 'https://img.test/b.png'::text)$$, 'a sign-in after a rename refreshes the Twitch row');
SELECT results_eq($$SELECT name, avatar_url FROM public.users WHERE id = '53900000-0000-4000-8000-000000000001'$$,
  $$VALUES ('Sw539_Renamed'::text, 'https://img.test/b.png'::text)$$, 'and the users copy');

-- Twitch sign-in: repair of a half-made account ----------------------------------
DELETE FROM public.users WHERE id = '53900000-0000-4000-8000-000000000001';
UPDATE auth.identities SET last_sign_in_at = now() WHERE user_id = '53900000-0000-4000-8000-000000000001';
SELECT results_eq($$SELECT u.name, t.twitch_user_id FROM public.users u
    JOIN public.integrations_twitch t ON t.user_id = u.id WHERE u.id = '53900000-0000-4000-8000-000000000001'$$,
  $$VALUES ('Sw539_Renamed'::text, '9539000001'::text)$$, 'a sign-in puts back the users and Twitch rows');

-- A sign-in of the conflicting account neither fails nor takes the id ------------
SELECT lives_ok($$UPDATE auth.identities SET last_sign_in_at = now() WHERE user_id = '53900000-0000-4000-8000-000000000003'$$,
  'a sign-in with a Twitch id held elsewhere is not blocked by the trigger');
SELECT results_eq($$SELECT user_id FROM public.integrations_twitch WHERE twitch_user_id = '9539000001'$$,
  ARRAY['53900000-0000-4000-8000-000000000001'::uuid], 'the id stays with the account that holds it');

-- Email follows auth.users --------------------------------------------------------
UPDATE auth.users SET email = 'sw539-new@test.local' WHERE id = '53900000-0000-4000-8000-000000000001';
SELECT results_eq($$SELECT email FROM public.users WHERE id = '53900000-0000-4000-8000-000000000001'$$,
  ARRAY['sw539-new@test.local'], 'users.email follows an email change');

-- The integration email copies are no longer written ----------------------------
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE user_id = '53900000-0000-4000-8000-000000000001' AND email IS NOT NULL$$,
  'integrations_twitch.email is not written');

-- A second Twitch identity on the account doesn't overwrite its channel ---------
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9539000009', '53900000-0000-4000-8000-000000000001',
   '{"provider_id":"9539000009","nickname":"sw539_alt","avatar_url":"https://img.test/alt.png"}', 'twitch');
UPDATE auth.identities SET last_sign_in_at = now() WHERE provider_id = '9539000009';
SELECT results_eq($$SELECT t.twitch_user_id, t.twitch_username, u.name FROM public.integrations_twitch t
    JOIN public.users u ON u.id = t.user_id WHERE t.user_id = '53900000-0000-4000-8000-000000000001'$$,
  $$VALUES ('9539000001'::text, 'Sw539_Renamed'::text, 'Sw539_Renamed'::text)$$,
  'a sign-in with a second Twitch identity leaves the channel row and name alone');

-- Only the service role reaches the helpers ---------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.upsert_user_row(uuid)', 'EXECUTE'), 'anon cannot call upsert_user_row');
SELECT ok(NOT has_function_privilege('authenticated', 'public.upsert_user_row(uuid)', 'EXECUTE'), 'authenticated cannot call upsert_user_row');
SELECT ok(NOT has_function_privilege('anon', 'public.insert_twitch_integration(uuid, jsonb)', 'EXECUTE'), 'anon cannot call insert_twitch_integration');
SELECT ok(NOT has_function_privilege('authenticated', 'public.insert_twitch_integration(uuid, jsonb)', 'EXECUTE'), 'authenticated cannot call insert_twitch_integration');

-- An admin grant whose audit event fails is refused ------------------------------
SELECT lives_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('53900000-0000-4000-8000-000000000001', 'admin')$$,
  'an admin grant with its audit event goes through');
-- emit_platform_event returns null when it can't log; stand in for that failure.
CREATE OR REPLACE FUNCTION public.emit_platform_event(p_event_type text, p_subject_user_id uuid DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}') RETURNS bigint LANGUAGE sql AS $f$ SELECT NULL::bigint $f$;
SELECT throws_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('53900000-0000-4000-8000-000000000003', 'admin')$$,
  'P0001', NULL, 'an admin grant whose audit event fails is refused');

SELECT * FROM finish();
ROLLBACK;
