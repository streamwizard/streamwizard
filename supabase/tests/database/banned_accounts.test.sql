-- Permanent bans (20261216223800): banned_accounts is service-role only, and
-- once the banned account is gone its Twitch and Discord ids can't be used to
-- sign up or link again. While the account exists, its own identities still
-- write (the GoTrue ban is what refuses sign-in then).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52100000-0000-4000-8000-0000000000a1', 'banned-a@test.local', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000b1', 'banned-b@test.local', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000c1', 'banned-c@test.local', '{"provider":"email"}', '{}');

-- Access -------------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.banned_accounts', '42501', NULL, 'anon cannot read bans');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"52100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok('SELECT 1 FROM public.banned_accounts', '42501', NULL, 'a signed-in user cannot read bans');
SELECT throws_ok($$INSERT INTO public.banned_accounts (twitch_user_id, reason) VALUES ('1', 'x')$$,
  '42501', NULL, 'a signed-in user cannot write bans');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT lives_ok($$INSERT INTO public.banned_accounts (user_id, twitch_user_id, discord_user_id, reason) VALUES
  ('52100000-0000-4000-8000-0000000000a1', '952100001', '952100000000000001', 'Spam')$$,
  'the service role records a ban');
SELECT throws_ok($$INSERT INTO public.banned_accounts (twitch_user_id, reason) VALUES ('952100009', '')$$,
  '23514', NULL, 'a ban needs a reason');
RESET ROLE;

-- While the banned account exists -------------------------------------------------
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100001', '52100000-0000-4000-8000-0000000000a1', '{"sub":"952100001"}', 'twitch')$$,
  'the banned account''s own identity still writes');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100000000000001', '52100000-0000-4000-8000-0000000000b1', '{"sub":"952100000000000001"}', 'discord')$$,
  'P0001', 'account banned', 'another account cannot link the banned Discord id');

-- After the purge deletes the account ----------------------------------------------
DELETE FROM auth.users WHERE id = '52100000-0000-4000-8000-0000000000a1';
SELECT results_eq($$SELECT user_id, twitch_user_id, reason FROM public.banned_accounts WHERE twitch_user_id = '952100001'$$,
  $$VALUES (NULL::uuid, '952100001'::text, 'Spam'::text)$$,
  'the ban record outlives the account, with only the ids, reason and date');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100001', '52100000-0000-4000-8000-0000000000c1', '{"sub":"952100001"}', 'twitch')$$,
  'P0001', 'account banned', 'a new sign-up with the banned Twitch id is refused');
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100002', '52100000-0000-4000-8000-0000000000c1', '{"sub":"952100002"}', 'twitch')$$,
  'other Twitch ids sign up as usual');

-- Unbanning removes the record, and the ids work again.
DELETE FROM public.banned_accounts WHERE twitch_user_id = '952100001';
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100001', '52100000-0000-4000-8000-0000000000b1', '{"sub":"952100001"}', 'twitch')$$,
  'a lifted ban no longer blocks the id');

SELECT * FROM finish();
ROLLBACK;
