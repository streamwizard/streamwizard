-- Permanent bans (20261222143100): banned_accounts is service-role only, and
-- once the banned account is gone its Twitch and Discord ids can't be used to
-- sign up or link again. While the account exists, its own identities still
-- write (the GoTrue ban is what refuses sign-in then). An account is due for
-- deletion after 90 days, and only while the ban still stands.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52100000-0000-4000-8000-0000000000a1', 'banned-a@test.local', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000b1', 'banned-b@test.local', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000c1', 'banned-c@test.local', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000f1', 'banned-f@test.local', '{"provider":"twitch"}', '{"provider_id":"952100006","nickname":"banned_f"}');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100006', '52100000-0000-4000-8000-0000000000f1', '{"sub":"952100006","provider_id":"952100006","nickname":"banned_f"}', 'twitch');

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

-- Due for deletion ---------------------------------------------------------------
-- d1 has no email address; e1's ban was lifted but its row was left behind.
INSERT INTO auth.users (id, email, banned_until, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52100000-0000-4000-8000-0000000000d1', NULL, now() + interval '100 years', '{"provider":"email"}', '{}'),
  ('52100000-0000-4000-8000-0000000000e1', 'banned-e@test.local', NULL, '{"provider":"email"}', '{}');
INSERT INTO public.banned_accounts (user_id, reason, banned_at) VALUES
  ('52100000-0000-4000-8000-0000000000d1', 'Spam', now() - interval '2 years'),
  ('52100000-0000-4000-8000-0000000000e1', 'Spam', now() - interval '2 years');

SELECT results_eq($$SELECT purge_due_at FROM public.banned_accounts WHERE user_id = '52100000-0000-4000-8000-0000000000d1'$$,
  $$SELECT now() + interval '90 days'$$, 'an old ban gets its 90 days from when the row is written');
SELECT ok(NOT public.banned_account_is_due('52100000-0000-4000-8000-0000000000d1'), 'not due before the 90 days have passed');

UPDATE public.banned_accounts SET purge_due_at = now() - interval '1 day' WHERE user_id IN
  ('52100000-0000-4000-8000-0000000000d1', '52100000-0000-4000-8000-0000000000e1');
SELECT ok(public.banned_account_is_due('52100000-0000-4000-8000-0000000000d1'), 'due after 90 days, also without an email address');
SELECT ok(NOT public.banned_account_is_due('52100000-0000-4000-8000-0000000000e1'), 'not due once the ban is lifted');
SELECT results_eq($$SELECT user_id FROM public.list_banned_accounts_due(1000) WHERE user_id::text LIKE '52100000-%'$$,
  ARRAY['52100000-0000-4000-8000-0000000000d1'::uuid], 'only the account that is still banned is listed');

UPDATE auth.users SET banned_until = now() + interval '7 days' WHERE id = '52100000-0000-4000-8000-0000000000d1';
SELECT ok(NOT public.banned_account_is_due('52100000-0000-4000-8000-0000000000d1'), 'a temporary ban never deletes the account');
UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = '52100000-0000-4000-8000-0000000000d1';
DELETE FROM public.banned_accounts WHERE user_id = '52100000-0000-4000-8000-0000000000d1';
SELECT ok(NOT public.banned_account_is_due('52100000-0000-4000-8000-0000000000d1'), 'not due without a ban record');

SELECT ok(NOT has_function_privilege('authenticated', 'public.banned_account_is_due(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.banned_account_is_due(uuid)', 'EXECUTE'), 'users cannot ask who is due');
SELECT ok(NOT has_function_privilege('authenticated', 'public.list_banned_accounts_due(integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.list_banned_accounts_due(integer)', 'EXECUTE'), 'users cannot list who is due');
SELECT ok(has_function_privilege('service_role', 'public.list_banned_accounts_due(integer)', 'EXECUTE'), 'the service role can');

-- While the banned account exists -------------------------------------------------
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100001', '52100000-0000-4000-8000-0000000000a1', '{"sub":"952100001","provider_id":"952100001","nickname":"banned_a"}', 'twitch')$$,
  'the banned account''s own identity still writes');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100000000000001', '52100000-0000-4000-8000-0000000000f1', '{"sub":"952100000000000001"}', 'discord')$$,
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
  VALUES ('952100002', '52100000-0000-4000-8000-0000000000c1', '{"sub":"952100002","provider_id":"952100002","nickname":"banned_c"}', 'twitch')$$,
  'other Twitch ids sign up as usual');

-- Unbanning removes the record, and the ids work again.
DELETE FROM public.banned_accounts WHERE twitch_user_id = '952100001';
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952100001', '52100000-0000-4000-8000-0000000000b1', '{"sub":"952100001","provider_id":"952100001","nickname":"banned_b"}', 'twitch')$$,
  'a lifted ban no longer blocks the id');

SELECT * FROM finish();
ROLLBACK;
