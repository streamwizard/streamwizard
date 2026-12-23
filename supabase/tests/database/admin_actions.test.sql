-- The admin log (20270225120000): only the service role reaches it, and a row
-- has room for ids and fixed words, not for text someone typed.
-- Its period is in data_retention.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('80900000-0000-4000-8000-0000000000a1', 'sw809-admin@test.local', '{"provider":"email"}', '{}'),
  ('80900000-0000-4000-8000-0000000000b1', 'sw809-user@test.local', '{"provider":"email"}', '{}');

-- Browser roles ------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.admin_actions', '42501', NULL, 'anon cannot read the admin log');
RESET ROLE;
SELECT set_config('request.jwt.claims',
  '{"sub":"80900000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal2"}', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT 1 FROM public.admin_actions', '42501', NULL, 'a signed-in user cannot read the admin log');
SELECT throws_ok($$INSERT INTO public.admin_actions (actor_user_id, action, result)
  VALUES ('80900000-0000-4000-8000-0000000000b1', 'users.ban', 'done')$$, '42501', NULL, 'nor write to it');
RESET ROLE;

-- What a row takes ------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok($$INSERT INTO public.admin_actions (actor_user_id, action, subject_user_id, target, result) VALUES
  ('80900000-0000-4000-8000-0000000000a1', 'users.reset-authenticator', '80900000-0000-4000-8000-0000000000b1', NULL, 'done'),
  ('80900000-0000-4000-8000-0000000000a1', 'nodes.read-obs-password', '80900000-0000-4000-8000-0000000000b1',
   '80900000-0000-4000-8000-0000000000c1', 'failed'),
  ('80900000-0000-4000-8000-0000000000a1', 'vms.save-alerts', NULL, 'host-1/104', 'done')$$, 'ids and fixed words fit');
SELECT throws_ok($$INSERT INTO public.admin_actions (actor_user_id, action, target, result)
  VALUES ('80900000-0000-4000-8000-0000000000a1', 'users.ban', 'someone@test.local', 'done')$$, '23514', NULL,
  'a target is not an email address');
SELECT throws_ok($$INSERT INTO public.admin_actions (actor_user_id, action, target, result)
  VALUES ('80900000-0000-4000-8000-0000000000a1', 'users.ban', 'because of spam', 'done')$$, '23514', NULL,
  'a target is not a sentence');
SELECT throws_ok($$INSERT INTO public.admin_actions (actor_user_id, action, result)
  VALUES ('80900000-0000-4000-8000-0000000000a1', 'Banned them for spam', 'done')$$, '23514', NULL,
  'an action is a key');
SELECT throws_ok($$INSERT INTO public.admin_actions (actor_user_id, action, result)
  VALUES ('80900000-0000-4000-8000-0000000000a1', 'users.ban', 'maybe')$$, '23514', NULL, 'it worked or it failed');
SELECT throws_ok($$INSERT INTO public.admin_actions (action, result) VALUES ('users.ban', 'done')$$, '23502', NULL,
  'a row always says who');
RESET ROLE;

-- After the account is gone ----------------------------------------------------------
SELECT lives_ok($$SELECT public.delete_user_data_by_user_id('80900000-0000-4000-8000-0000000000b1')$$, 'the account data goes');
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '80900000-0000-4000-8000-0000000000b1'$$, 'and the sign-in account');
SELECT is((SELECT count(*)::int FROM public.admin_actions WHERE subject_user_id = '80900000-0000-4000-8000-0000000000b1'), 2,
  'the rows about it stay, with only its id');
SELECT lives_ok($$INSERT INTO public.admin_actions (actor_user_id, action, subject_user_id, result)
  VALUES ('80900000-0000-4000-8000-0000000000a1', 'users.delete', '80900000-0000-4000-8000-0000000000b1', 'done')$$,
  'the row about the deletion itself is written after it');

SELECT * FROM finish();
ROLLBACK;
