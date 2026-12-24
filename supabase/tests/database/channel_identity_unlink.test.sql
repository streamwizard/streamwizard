-- The Twitch identity an account's channel row was made from stays on the
-- account while the row does (20270203100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

-- A: a Twitch sign-up (the sign-up triggers write its channel row), with a
-- Discord identity and a second Twitch identity. (An account has one Twitch
-- account, 20270226200000: checked at commit, which this test doesn't reach.)
-- B: a Twitch sign-up whose channel row is removed further down.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('27010310-0000-4000-8000-0000000000a1', 'unlink-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9270103001","nickname":"unlink_streamer_a"}'),
  ('27010310-0000-4000-8000-0000000000b1', 'unlink-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9270103002","nickname":"unlink_streamer_b"}');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103001', '27010310-0000-4000-8000-0000000000a1',
   '{"sub":"9270103001","provider_id":"9270103001","nickname":"unlink_streamer_a"}', 'twitch'),
  ('927010300000000001', '27010310-0000-4000-8000-0000000000a1',
   '{"sub":"927010300000000001","provider_id":"927010300000000001"}', 'discord'),
  ('9270103009', '27010310-0000-4000-8000-0000000000a1',
   '{"sub":"9270103009","provider_id":"9270103009","nickname":"unlink_alt"}', 'twitch'),
  ('9270103002', '27010310-0000-4000-8000-0000000000b1',
   '{"sub":"9270103002","provider_id":"9270103002","nickname":"unlink_streamer_b"}', 'twitch');

SELECT results_eq($$SELECT twitch_user_id FROM public.integrations_twitch WHERE user_id = '27010310-0000-4000-8000-0000000000a1'$$,
  ARRAY['9270103001'], 'the account''s channel is the Twitch id it signed up with');

-- The channel's identity stays ------------------------------------------------------
SELECT throws_ok($$DELETE FROM auth.identities WHERE provider = 'twitch' AND provider_id = '9270103001'$$,
  'P0001', 'the Twitch identity of the account''s channel cannot be removed',
  'removing the Twitch identity of the account''s channel is refused');

SELECT throws_ok($$DELETE FROM auth.identities WHERE user_id = '27010310-0000-4000-8000-0000000000a1'$$,
  'P0001', NULL, 'removing all of the account''s identities at once is refused as a whole');

SELECT results_eq($$SELECT count(*)::int FROM auth.identities WHERE user_id = '27010310-0000-4000-8000-0000000000a1'$$,
  ARRAY[3], 'the account keeps all three identities');
SELECT results_eq($$SELECT user_id FROM public.integrations_twitch WHERE twitch_user_id = '9270103001'$$,
  ARRAY['27010310-0000-4000-8000-0000000000a1'::uuid], 'and its channel row');

-- Other identities are not affected -------------------------------------------------
SELECT lives_ok($$DELETE FROM auth.identities WHERE provider = 'discord' AND provider_id = '927010300000000001'$$,
  'a Discord identity can still be unlinked');
SELECT lives_ok($$DELETE FROM auth.identities WHERE provider = 'twitch' AND provider_id = '9270103009'$$,
  'a second Twitch identity that is not the account''s channel can be unlinked');
SELECT results_eq($$SELECT provider_id FROM auth.identities WHERE user_id = '27010310-0000-4000-8000-0000000000a1'$$,
  ARRAY['9270103001'], 'only the channel''s identity is left');

-- Without a channel row there is nothing to keep together -------------------------
SELECT throws_ok($$DELETE FROM auth.identities WHERE provider = 'twitch' AND provider_id = '9270103002'$$,
  'P0001', NULL, 'the second account''s channel identity is kept as well');
DELETE FROM public.integrations_twitch WHERE user_id = '27010310-0000-4000-8000-0000000000b1';
SELECT lives_ok($$DELETE FROM auth.identities WHERE provider = 'twitch' AND provider_id = '9270103002'$$,
  'once the channel row is gone, the Twitch identity can be removed');

-- Deleting the account takes the identity and the channel row with it -------------
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '27010310-0000-4000-8000-0000000000a1'$$,
  'an account with a channel row and its Twitch identity can be deleted');
SELECT is_empty($$SELECT 1 FROM auth.identities WHERE user_id = '27010310-0000-4000-8000-0000000000a1'$$,
  'its identities are gone');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE twitch_user_id = '9270103001'$$,
  'and so is its channel row');

-- The trigger function is not an API ------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.refuse_channel_identity_unlink()', 'EXECUTE'),
  'anon cannot execute refuse_channel_identity_unlink');
SELECT ok(NOT has_function_privilege('authenticated', 'public.refuse_channel_identity_unlink()', 'EXECUTE'),
  'authenticated cannot execute refuse_channel_identity_unlink');

SELECT * FROM finish();
ROLLBACK;
