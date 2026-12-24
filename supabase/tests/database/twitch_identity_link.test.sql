-- A Twitch identity added to an existing account gets its channel row at once
-- (20270203120000), with the same rules as a Twitch sign-in (20261222160000).
-- Which accounts can get one is in sign_in_methods.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

SELECT has_trigger('auth', 'identities', 'on_auth_twitch_identity_created',
  'auth.identities has the trigger for new Twitch identities');

-- A, C, D and E exist without Twitch. B signs up with Twitch.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('27010312-0000-4000-8000-0000000000a1', 'link-a@test.local', '{"provider":"email"}', '{}'),
  ('27010312-0000-4000-8000-0000000000c1', 'link-c@test.local', '{"provider":"email"}', '{}'),
  ('27010312-0000-4000-8000-0000000000d1', 'link-d@test.local', '{"provider":"email"}', '{}'),
  ('27010312-0000-4000-8000-0000000000e1', 'link-e@test.local', '{"provider":"email"}', '{}');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE user_id = '27010312-0000-4000-8000-0000000000a1'$$,
  'an account without Twitch has no channel row');

-- Linking Twitch to an existing account ---------------------------------------------
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103101', '27010312-0000-4000-8000-0000000000a1',
   '{"sub":"9270103101","provider_id":"9270103101","nickname":"Link_A","name":"link_a","avatar_url":"https://img.test/link-a.png","custom_claims":{"broadcaster_type":"affiliate"}}',
   'twitch')$$,
  'a Twitch identity can be added to an existing account');
SELECT results_eq($$SELECT twitch_user_id, twitch_username, profile_image_url, broadcaster_type
    FROM public.integrations_twitch WHERE user_id = '27010312-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('9270103101'::text, 'Link_A'::text, 'https://img.test/link-a.png'::text, 'affiliate'::text)$$,
  'the account gets its channel row right away, without a second sign-in');
SELECT results_eq($$SELECT name, avatar_url FROM public.users WHERE id = '27010312-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('Link_A'::text, 'https://img.test/link-a.png'::text)$$, 'and the users copy of the Twitch name and picture');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"27010312-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT ok(public.user_owns_channel('9270103101'), 'the account owns its new channel');
SET LOCAL "request.jwt.claims" TO '{"sub":"27010312-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT ok(NOT public.user_owns_channel('9270103101'), 'another account does not');
RESET ROLE;

-- Twitch sign-up: the user row first, then the identity -----------------------------
SELECT lives_ok($$WITH u AS (
    INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
      ('27010312-0000-4000-8000-0000000000b1', 'link-b@test.local', '{"provider":"twitch"}',
       '{"sub":"9270103102","provider_id":"9270103102","nickname":"Link_B","name":"link_b"}') RETURNING id
  ) INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
    SELECT '9270103102', id, '{"sub":"9270103102","provider_id":"9270103102","nickname":"Link_B","name":"link_b"}', 'twitch' FROM u$$,
  'a Twitch sign-up still works');
SELECT results_eq($$SELECT twitch_user_id, twitch_username FROM public.integrations_twitch
    WHERE user_id = '27010312-0000-4000-8000-0000000000b1'$$,
  $$VALUES ('9270103102'::text, 'Link_B'::text)$$, 'with one channel row');
SELECT results_eq($$SELECT count(*)::int FROM public.platform_events
    WHERE event_type = 'user.created' AND subject_user_id = '27010312-0000-4000-8000-0000000000b1'$$,
  ARRAY[1], 'and one user.created event');

-- A Twitch id another account holds is not taken over -------------------------------
-- (auth.identities allows a provider id once, so the copy differs in that column.)
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103102-copy', '27010312-0000-4000-8000-0000000000c1',
   '{"sub":"9270103102","provider_id":"9270103102","nickname":"link_copycat"}', 'twitch')$$,
  'adding a Twitch identity whose channel another account holds is not blocked by the trigger');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE user_id = '27010312-0000-4000-8000-0000000000c1'$$,
  'but gives the account no channel row');
SELECT results_eq($$SELECT user_id, twitch_username FROM public.integrations_twitch WHERE twitch_user_id = '9270103102'$$,
  $$VALUES ('27010312-0000-4000-8000-0000000000b1'::uuid, 'Link_B'::text)$$, 'the channel stays with the account that holds it');

-- A second Twitch identity doesn't replace the account's channel --------------------
-- (An account has one, 20270226200000: checked at commit, which this test
-- doesn't reach.)
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103109', '27010312-0000-4000-8000-0000000000a1',
   '{"sub":"9270103109","provider_id":"9270103109","nickname":"link_alt","avatar_url":"https://img.test/alt.png"}', 'twitch');
SELECT results_eq($$SELECT t.twitch_user_id, t.twitch_username, u.name FROM public.integrations_twitch t
    JOIN public.users u ON u.id = t.user_id WHERE t.user_id = '27010312-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('9270103101'::text, 'Link_A'::text, 'Link_A'::text)$$,
  'a second Twitch identity leaves the channel row and name alone');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE twitch_user_id = '9270103109'$$,
  'and makes no row of its own');

-- A banned account is left alone ----------------------------------------------------
UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = '27010312-0000-4000-8000-0000000000d1';
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103104', '27010312-0000-4000-8000-0000000000d1',
   '{"sub":"9270103104","provider_id":"9270103104","nickname":"link_banned"}', 'twitch')$$,
  'an identity write on a banned account does not error');
SELECT is_empty($$SELECT 1 FROM public.integrations_twitch WHERE user_id = '27010312-0000-4000-8000-0000000000d1'$$,
  'and builds no channel row');

-- Other providers are not channels --------------------------------------------------
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('927010310000000005', '27010312-0000-4000-8000-0000000000b1',
   '{"sub":"927010310000000005","provider_id":"927010310000000005","nickname":"link_discord"}', 'discord')$$,
  'a Discord identity is added to an account with Twitch');
SELECT results_eq($$SELECT twitch_user_id, twitch_username FROM public.integrations_twitch
    WHERE user_id = '27010312-0000-4000-8000-0000000000b1'$$,
  $$VALUES ('9270103102'::text, 'Link_B'::text)$$, 'and leaves its channel row alone');

-- A Twitch identity that can't become a channel is refused, not half-made -----------
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9270103105', '27010312-0000-4000-8000-0000000000e1', '{"sub":"9270103105","provider_id":"9270103105"}', 'twitch')$$,
  '23502', NULL, 'a Twitch identity whose channel row fails is refused');
SELECT is_empty($$SELECT 1 FROM auth.identities WHERE provider = 'twitch' AND user_id = '27010312-0000-4000-8000-0000000000e1'$$,
  'and leaves no identity behind');

SELECT * FROM finish();
ROLLBACK;
