-- Banned identities (20270220100000): a ban record lists every sign-in
-- identity of the account, not only the Twitch and Discord id of its channel
-- and Discord link. The list is service-role only, written by triggers, kept
-- when the account is deleted and removed when the ban is lifted.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52700000-0000-4000-8000-0000000000a1', 'identities-a@test.local', '{"provider":"email"}', '{}'),
  ('52700000-0000-4000-8000-0000000000b1', 'identities-b@test.local', '{"provider":"email"}', '{}'),
  ('52700000-0000-4000-8000-0000000000c1', 'identities-c@test.local', '{"provider":"email"}', '{}'),
  ('52700000-0000-4000-8000-0000000000d1', 'identities-d@test.local', '{"provider":"email"}', '{}');

-- a1 has two Twitch identities, a Discord identity and an email identity (whose
-- id is the account's own id). Its ban record names only the first Twitch id.
-- The email identity goes first, because an account with Twitch gets none. That
-- an account has one Twitch account is checked at commit, which this test
-- doesn't reach (20270226200000).
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('52700000-0000-4000-8000-0000000000a1', '52700000-0000-4000-8000-0000000000a1', '{"sub":"52700000-0000-4000-8000-0000000000a1"}', 'email'),
  ('952700001', '52700000-0000-4000-8000-0000000000a1', '{"sub":"952700001","provider_id":"952700001","nickname":"identities_a"}', 'twitch'),
  ('952700002', '52700000-0000-4000-8000-0000000000a1', '{"sub":"952700002","provider_id":"952700002","nickname":"identities_a2"}', 'twitch'),
  ('952700000000000001', '52700000-0000-4000-8000-0000000000a1', '{"sub":"952700000000000001"}', 'discord');
-- The others sign in with Twitch.
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('952700011', '52700000-0000-4000-8000-0000000000b1', '{"sub":"952700011","provider_id":"952700011","nickname":"identities_b"}', 'twitch'),
  ('952700012', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700012","provider_id":"952700012","nickname":"identities_c"}', 'twitch'),
  ('952700013', '52700000-0000-4000-8000-0000000000d1', '{"sub":"952700013","provider_id":"952700013","nickname":"identities_d"}', 'twitch');
-- d1 is banned too, and lifted further down.
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('952700000000000004', '52700000-0000-4000-8000-0000000000d1', '{"sub":"952700000000000004"}', 'discord');
-- A Discord joins a ban once its link is finished (20270226210000).
UPDATE auth.identities SET identity_data = identity_data || '{"link_finished": true}'
  WHERE provider_id IN ('952700000000000001', '952700000000000004');

-- Access -------------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.banned_identities', '42501', NULL, 'anon cannot read banned identities');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"52700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok('SELECT 1 FROM public.banned_identities', '42501', NULL, 'a signed-in user cannot read banned identities');
SELECT throws_ok($$INSERT INTO public.banned_identities (ban_id, provider, provider_id) VALUES (gen_random_uuid(), 'twitch', '1')$$,
  '42501', NULL, 'a signed-in user cannot write banned identities');
SELECT throws_ok($$DELETE FROM public.banned_identities$$, '42501', NULL, 'a signed-in user cannot delete banned identities');
RESET ROLE;

SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.banned_identities'::regclass), 'row level security is on');
SELECT is((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'banned_identities'), 0::bigint,
  'no policy opens the table');
SELECT ok(NOT has_function_privilege('authenticated', 'public.copy_identities_to_ban()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.copy_identities_to_ban()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.add_identity_to_ban()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.add_identity_to_ban()', 'EXECUTE'), 'users cannot call the trigger functions');

-- Recording a ban ----------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok($$INSERT INTO public.banned_accounts (user_id, twitch_user_id, reason) VALUES
  ('52700000-0000-4000-8000-0000000000a1', '952700001', 'Spam'),
  ('52700000-0000-4000-8000-0000000000d1', NULL, 'Spam')$$,
  'the service role records the bans');
SELECT results_eq($$SELECT bi.provider, bi.provider_id FROM public.banned_identities bi
    JOIN public.banned_accounts b ON b.id = bi.ban_id
    WHERE b.user_id = '52700000-0000-4000-8000-0000000000a1' ORDER BY 1, 2$$,
  $$VALUES ('discord'::text, '952700000000000001'::text), ('twitch', '952700001'), ('twitch', '952700002')$$,
  'the record lists every identity of the account, without the one that is its own id');
-- web-admin records a ban again by deleting the row and writing a new one.
DELETE FROM public.banned_accounts WHERE user_id = '52700000-0000-4000-8000-0000000000a1';
INSERT INTO public.banned_accounts (user_id, twitch_user_id, reason) VALUES
  ('52700000-0000-4000-8000-0000000000a1', '952700001', 'Spam again');
SELECT is((SELECT count(*) FROM public.banned_identities bi JOIN public.banned_accounts b ON b.id = bi.ban_id
    WHERE b.user_id = '52700000-0000-4000-8000-0000000000a1' AND b.reason = 'Spam again'), 3::bigint,
  'recording the ban again keeps one list, under the new record');
RESET ROLE;

-- While the banned account exists -------------------------------------------------
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700000000000002', '52700000-0000-4000-8000-0000000000a1', '{"sub":"952700000000000002"}', 'google')$$,
  'the banned account''s own identity still writes');
SELECT ok(EXISTS (SELECT 1 FROM public.banned_identities WHERE provider = 'google' AND provider_id = '952700000000000002'),
  'an identity added after the ban joins the record');
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700000000000003', '52700000-0000-4000-8000-0000000000b1', '{"sub":"952700000000000003"}', 'discord')$$,
  'an account without a ban links as usual');
SELECT is((SELECT count(*) FROM public.banned_identities WHERE provider_id = '952700000000000003'), 0::bigint,
  'and its identity is on no list');

-- After the account is deleted -------------------------------------------------------
DELETE FROM auth.users WHERE id = '52700000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.banned_identities bi JOIN public.banned_accounts b ON b.id = bi.ban_id
    WHERE b.twitch_user_id = '952700001' AND b.user_id IS NULL), 4::bigint,
  'the list outlives the account');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700002', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700002","provider_id":"952700002","nickname":"identities_c"}', 'twitch')$$,
  'P0001', 'account banned', 'a sign-up with the account''s second Twitch identity is refused');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700000000000001', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700000000000001"}', 'discord')$$,
  'P0001', 'account banned', 'so is its Discord identity, which the ban record itself never named');
SELECT throws_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700000000000002', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700000000000002"}', 'google')$$,
  'P0001', 'account banned', 'and the identity it added after the ban');
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700002', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700002"}', 'discord')$$,
  'the same id at another provider is a different identity');

-- Lifting a ban --------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok($$DELETE FROM public.banned_accounts WHERE user_id = '52700000-0000-4000-8000-0000000000d1'$$,
  'the service role lifts a ban');
RESET ROLE;
SELECT is((SELECT count(*) FROM public.banned_identities WHERE provider_id = '952700000000000004'), 0::bigint,
  'lifting the ban removes its identities');
DELETE FROM auth.users WHERE id = '52700000-0000-4000-8000-0000000000d1';
SELECT lives_ok($$INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('952700000000000004', '52700000-0000-4000-8000-0000000000c1', '{"sub":"952700000000000004"}', 'discord')$$,
  'a lifted ban no longer blocks the identity');

SELECT * FROM finish();
ROLLBACK;
