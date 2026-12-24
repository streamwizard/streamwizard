-- Which sign-in methods an account can have (20270226200000): it is made with
-- Twitch and has one Twitch account, Discord comes on top of that, and an
-- address Discord hasn't confirmed is not kept.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(48);

SELECT results_eq($$SELECT tgname::text COLLATE "default" FROM pg_trigger WHERE tgrelid = 'auth.identities'::regclass
    AND tgdeferrable AND tginitdeferred ORDER BY 1$$,
  ARRAY['check_new_identity_at_commit'], 'a new sign-in method is checked again at the end of its transaction');
-- Here at the end of each statement, so every INSERT shows its own answer.
SET CONSTRAINTS ALL IMMEDIATE;

-- A new account, the way Supabase Auth makes one: the user, then its sign-in method.
CREATE FUNCTION pg_temp.sign_up(p_user uuid, p_provider text, p_id text, p_email text, p_verified boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE
  v_data jsonb := jsonb_build_object('sub', p_id, 'provider_id', p_id, 'nickname', 'methods_' || p_id, 'full_name', 'methods_' || p_id,
    'email', p_email, 'email_verified', p_verified);
BEGIN
  INSERT INTO auth.users (id, email, created_at, raw_app_meta_data, raw_user_meta_data)
    VALUES (p_user, p_email, now(), jsonb_build_object('provider', p_provider), v_data);
  PERFORM pg_temp.add_method(p_user, p_provider, p_id, p_email, p_verified, now());
END $f$;
-- One more sign-in method on an account, a day after it was made unless said otherwise.
CREATE FUNCTION pg_temp.add_method(p_user uuid, p_provider text, p_id text, p_email text, p_verified boolean DEFAULT true,
  p_at timestamptz DEFAULT now() + interval '1 day') RETURNS void
LANGUAGE sql AS $f$
  INSERT INTO auth.identities (provider_id, user_id, provider, created_at, identity_data) VALUES (p_id, p_user, p_provider, p_at,
    jsonb_build_object('sub', p_id, 'provider_id', p_id, 'nickname', 'methods_' || p_id, 'full_name', 'methods_' || p_id,
      'email', p_email, 'email_verified', p_verified));
$f$;
-- An account that began with Discord: here its Twitch and its channel come off again.
CREATE FUNCTION pg_temp.discord_account(p_user uuid, p_id text, p_email text, p_verified boolean) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sign_up(p_user, 'twitch', 'tmp' || p_id, 'tmp-' || p_email);
  PERFORM pg_temp.add_method(p_user, 'discord', p_id, p_email, p_verified, now());
  PERFORM public.finish_discord_link(p_user, p_id, p_email);
  DELETE FROM public.integrations_twitch WHERE user_id = p_user;
  DELETE FROM auth.identities WHERE provider_id = 'tmp' || p_id;
  UPDATE auth.users SET email = p_email WHERE id = p_user;
END $f$;
-- What Supabase Auth writes when somebody signs in again.
CREATE FUNCTION pg_temp.sign_in(p_id text) RETURNS void
LANGUAGE sql AS $f$ UPDATE auth.identities SET identity_data = identity_data, last_sign_in_at = now() WHERE provider_id = p_id $f$;
CREATE FUNCTION pg_temp.channel(p_user uuid) RETURNS text
LANGUAGE sql AS $f$ SELECT twitch_user_id FROM public.integrations_twitch WHERE user_id = p_user $f$;
CREATE FUNCTION pg_temp.address(p_id text) RETURNS text
LANGUAGE sql AS $f$ SELECT email FROM auth.identities WHERE provider_id = p_id $f$;

-- An account is made with Twitch ---------------------------------------------------
SELECT lives_ok($$SELECT pg_temp.sign_up('88000000-0000-4000-8000-0000000000a1', 'twitch', '9880001', 'a@methods.test')$$,
  'an account is made with Twitch');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000a1'), '9880001', 'and has its channel');
SELECT lives_ok($$SELECT pg_temp.sign_in('9880001')$$, 'it signs in again');
SELECT throws_ok($$SELECT pg_temp.sign_up('88000000-0000-4000-8000-0000000000b1', 'discord', '988000000000000001', 'b@methods.test')$$,
  'P0001', 'accounts are made with Twitch', 'an account is not made with Discord');
SELECT is_empty($$SELECT 1 FROM auth.users WHERE id = '88000000-0000-4000-8000-0000000000b1'$$, 'and leaves no user behind');

-- One Twitch account ------------------------------------------------------------------
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'twitch', '9880002', 'other@methods.test')$$,
  'P0001', 'second_twitch_account', 'an account has one Twitch account');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'twitch', '9880002', 'a@methods.test')$$,
  'P0001', 'second_twitch_account', 'also when both have the same address');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000a1'), '9880001', 'its channel stays as it was');
SELECT lives_ok($$SELECT pg_temp.sign_up('88000000-0000-4000-8000-0000000000a2', 'twitch', '9880002', 'other@methods.test')$$,
  'the other Twitch account makes its own account');
-- An account that has a channel but no sign-in methods.
INSERT INTO auth.users (id, email, created_at, raw_app_meta_data, raw_user_meta_data) VALUES
  ('88000000-0000-4000-8000-0000000000a3', 'a3@methods.test', now(), '{"provider":"twitch"}', '{"provider_id":"9880003","nickname":"methods_a3"}');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a3', 'twitch', '9880004', 'a3@methods.test')$$,
  'P0001', 'second_twitch_account', 'the channel an account has counts as its Twitch account');
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a3', 'twitch', '9880003', 'a3@methods.test')$$,
  'and the Twitch account of that channel can be added');
-- An account with its Twitch account but no channel row.
SELECT pg_temp.sign_up('88000000-0000-4000-8000-0000000000a4', 'twitch', '9880005', 'a4@methods.test');
DELETE FROM public.integrations_twitch WHERE twitch_user_id = '9880005';
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a4', 'twitch', '9880006', 'a4@methods.test')$$,
  'P0001', 'second_twitch_account', 'an account without a channel row has one Twitch account too');

-- Discord on an account with Twitch ------------------------------------------------
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'discord', '988000000000000001', 'A@methods.test')$$,
  'Discord is added to an account with Twitch');
-- It has its address, and signs in, once its link is finished (discord_link_finish.test.sql).
SELECT public.finish_discord_link('88000000-0000-4000-8000-0000000000a1', '988000000000000001', 'A@methods.test');
SELECT is(pg_temp.address('988000000000000001'), 'a@methods.test', 'with the address Discord has confirmed');
SELECT lives_ok($$SELECT pg_temp.sign_in('988000000000000001')$$, 'it signs in again');
SELECT is(pg_temp.address('988000000000000001'), 'a@methods.test', 'and keeps that address');
DELETE FROM auth.identities WHERE provider_id = '988000000000000001';
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'discord', '988000000000000001', 'a@methods.test')$$,
  'it can be removed and added again');

-- An address Discord hasn't confirmed ----------------------------------------------
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a2', 'discord', '988000000000000002', 'new@methods.test', false)$$,
  'a Discord account whose address is not confirmed can be added');
SELECT results_eq($$SELECT email, identity_data ? 'email', identity_data->>'full_name' FROM auth.identities WHERE provider_id = '988000000000000002'$$,
  $$VALUES (NULL::text, false, 'methods_988000000000000002'::text)$$, 'without that address, and with everything else');
SELECT public.finish_discord_link('88000000-0000-4000-8000-0000000000a2', '988000000000000002', 'new@methods.test');
UPDATE auth.identities SET identity_data = identity_data || '{"email":"new@methods.test"}' WHERE provider_id = '988000000000000002';
SELECT is(pg_temp.address('988000000000000002'), NULL, 'a later sign-in does not keep it either');
UPDATE auth.identities SET identity_data = identity_data || '{"email":"new@methods.test","email_verified":true}' WHERE provider_id = '988000000000000002';
SELECT is(pg_temp.address('988000000000000002'), 'new@methods.test', 'it is kept once Discord has confirmed it');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a2', 'discord', '988000000000000003', 'OTHER@methods.test', false)$$,
  'P0001', 'unverified_address', 'the account''s own address, not confirmed at Discord, is refused');
SELECT is_empty($$SELECT 1 FROM auth.identities WHERE provider_id = '988000000000000003'$$, 'and that Discord account is not added');
UPDATE auth.users SET email = 'earlier@methods.test' WHERE id = '88000000-0000-4000-8000-0000000000a2';
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a2', 'discord', '988000000000000003', 'other@methods.test', false)$$,
  'P0001', 'unverified_address', 'the address its Twitch account has now counts too');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a2', 'discord', '988000000000000003', 'Earlier@methods.test', false)$$,
  'P0001', 'unverified_address', 'and so does the one the account has');

-- No separate email sign-in ---------------------------------------------------------
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'email', '88000000-0000-4000-8000-0000000000a1', 'mail@methods.test')$$,
  'P0001', 'the address of this account comes from Twitch', 'an account with Twitch gets no separate email sign-in');
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES ('88000000-0000-4000-8000-0000000000c1', 'c@methods.test', '{"provider":"email"}', '{}');
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000c1', 'email', '88000000-0000-4000-8000-0000000000c1', 'c@methods.test')$$,
  'an account the service role makes with an email address has one');

-- Accounts that began with Discord ---------------------------------------------------
SELECT pg_temp.discord_account('88000000-0000-4000-8000-0000000000d1', '988000000000000011', 'd1@methods.test', true);
SELECT pg_temp.discord_account('88000000-0000-4000-8000-0000000000d2', '988000000000000012', 'd2@methods.test', true);
SELECT pg_temp.discord_account('88000000-0000-4000-8000-0000000000d3', '988000000000000013', 'd3@methods.test', false);
SELECT lives_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000d1', 'twitch', '9880011', 'D1@methods.test')$$,
  'an account that began with Discord gets its Twitch account when both have the same confirmed address');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000d1'), '9880011', 'and its channel');
SELECT lives_ok($$UPDATE auth.identities SET identity_data = identity_data || '{"email":"d1-later@methods.test"}' WHERE provider_id = '9880011'$$,
  'the Twitch account of its channel signs in with any address');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000d2', 'twitch', '9880012', 'else@methods.test')$$,
  'P0001', 'other_sign_in_method', 'not with another address');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000d2'), NULL, 'and it gets no channel');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000d3', 'twitch', '9880013', 'd3@methods.test')$$,
  'P0001', 'other_sign_in_method', 'not with an address Discord has not confirmed');
SELECT throws_ok($$SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000d2', 'email', '88000000-0000-4000-8000-0000000000d2', 'mail@methods.test')$$,
  'P0001', NULL, 'an account with Discord gets no separate email sign-in');

-- What counts is the account at the end of the transaction ------------------------
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000d3', 'twitch', '9880013', 'd3@methods.test');
DELETE FROM auth.identities WHERE provider_id = '988000000000000013';
SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'a method that the same sign-in takes off does not count');

-- A Twitch account that was added later and isn't the account's channel ---------------
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.discord_account('88000000-0000-4000-8000-0000000000e1', '988000000000000021', 'e1@methods.test', true);
SELECT pg_temp.discord_account('88000000-0000-4000-8000-0000000000e2', '988000000000000022', 'e2@methods.test', true);
SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000e1', 'twitch', '9880021', 'else1@methods.test');
SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000e2', 'twitch', '9880022', 'e2@methods.test');
SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'twitch', '9880023', 'else2@methods.test');
SELECT pg_temp.add_method('88000000-0000-4000-8000-0000000000a1', 'twitch', '9880024', 'a@methods.test');
DELETE FROM public.integrations_twitch WHERE twitch_user_id IN ('9880002', '9880021', '9880022');

SELECT throws_ok($$SELECT pg_temp.sign_in('9880021')$$, 'P0001', 'other_sign_in_method',
  'a Twitch account added later signs in only with an address the account has confirmed elsewhere');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000e1'), NULL, 'and gets no channel');
DELETE FROM auth.identities WHERE provider_id = '988000000000000021';
SELECT throws_ok($$SELECT pg_temp.sign_in('9880021')$$, 'P0001', 'other_sign_in_method',
  'the same when it is the only one left');
SELECT lives_ok($$SELECT pg_temp.sign_in('9880022')$$, 'with the same confirmed address at Discord it signs in');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000e2'), '9880022', 'and gets its channel');
SELECT throws_ok($$SELECT pg_temp.sign_in('9880023')$$, 'P0001', 'other_sign_in_method',
  'the same rule for a second Twitch account');
SELECT lives_ok($$SELECT pg_temp.sign_in('9880024')$$, 'which signs in with the address of the first');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000a1'), '9880001', 'and leaves the channel as it was');
SELECT lives_ok($$SELECT pg_temp.sign_in('9880002')$$, 'the Twitch account an account was made with always signs in');
SELECT is(pg_temp.channel('88000000-0000-4000-8000-0000000000a2'), '9880002', 'and gets a missing channel row back');

-- The trigger functions are not an API ----------------------------------------------
SELECT is_empty($$SELECT r, f FROM unnest(ARRAY['anon', 'authenticated']) r,
    unnest(ARRAY['check_new_identity', 'drop_unverified_address', 'check_new_identity_at_commit', 'handle_twitch_identity_update']) f
    WHERE has_function_privilege(r, 'public.' || f || '()', 'EXECUTE')$$, 'users cannot call the trigger functions');
SELECT is_empty($$SELECT p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'auth.identities'::regclass AND NOT t.tgisinternal
      AND NOT (p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig @> ARRAY['search_path=""'])$$,
  'every trigger on auth.identities runs as its owner, whoever writes the row');

SELECT * FROM finish();
ROLLBACK;
