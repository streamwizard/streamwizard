-- Admin rights in SQL need the admin role *and* a TOTP-verified (aal2)
-- session whose code was entered in the last 12 hours: is_strong_admin() and
-- the admin policies built on it (20261028130000, 20261029160000,
-- 20261028130100, 20270109100000).
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(44);

-- Fixtures (as postgres). handle_new_user creates the public.users rows.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('50900000-0000-4000-8000-0000000000a1', 'sw509-admin@test.local', '{"provider":"email"}', '{}'),
  ('50900000-0000-4000-8000-0000000000b1', 'sw509-user@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('50900000-0000-4000-8000-0000000000a1', 'admin');

INSERT INTO public.alert_events (rule_id, env, event_type, message)
  VALUES ('sw509.rule', 'dev', 'fired', 'sw509 alert');
INSERT INTO public.backup_events (source, event_type, severity, title, occurred_at, dedupe_key)
  VALUES ('pbs', 'job', 'info', 'sw509 backup', now(), 'sw509-backup-1');
SELECT public.emit_platform_event('swtest.admin_access', '50900000-0000-4000-8000-0000000000b1', NULL, '{}');
INSERT INTO public.products (id, name) VALUES ('sw509_product', 'SW-509 product');
INSERT INTO public.plans (id, product_id, name) VALUES ('sw509_plan', 'sw509_product', 'SW-509 plan');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('50900000-0000-4000-8000-0000000000b1', 'sw509_plan', 'active');
INSERT INTO public.feedback (user_id, category, priority, title, description)
  VALUES ('50900000-0000-4000-8000-0000000000b1', 'bug', 'low', 'SW-509', 'sw509 feedback');

-- A session token's claims. p_amr is the token's list of sign-in methods; an
-- aal2 token from Supabase Auth has a `totp` entry with the time its code was
-- verified, which pg_temp.totp() builds.
CREATE FUNCTION pg_temp.totp(p_age interval DEFAULT '0')
RETURNS jsonb
LANGUAGE sql
AS $$ SELECT jsonb_build_object('method', 'totp', 'timestamp', floor(extract(epoch FROM now() - p_age))) $$;

CREATE FUNCTION pg_temp.signed_in(p_sub text, p_aal text, p_amr jsonb DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', (
    jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)
    || CASE WHEN p_amr IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('amr', p_amr) END)::text, true);
END;
$$;

-- Who may call the helper ------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.is_strong_admin()', 'EXECUTE'),
  'anon cannot execute is_strong_admin');
SELECT ok(has_function_privilege('authenticated', 'public.is_strong_admin()', 'EXECUTE'),
  'authenticated can execute is_strong_admin (the policies call it)');
SELECT is((SELECT proconfig FROM pg_proc WHERE oid = 'public.is_strong_admin()'::regprocedure),
  ARRAY['search_path=""'], 'is_strong_admin runs with an empty search_path');

-- Admin with a plain Twitch session (aal1) ------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT ok(public.check_user_role('admin'), 'the admin role itself is found');
SELECT ok(NOT public.is_strong_admin(), 'aal1 admin is not a strong admin');
SELECT is_empty('SELECT 1 FROM public.alert_events', 'aal1 admin reads no alert events');
SELECT is_empty('SELECT 1 FROM public.backup_events', 'aal1 admin reads no backup events');
SELECT is_empty('SELECT 1 FROM public.platform_events', 'aal1 admin reads no platform events');
SELECT is_empty($$SELECT 1 FROM public.user_subscriptions WHERE plan_id = 'sw509_plan'$$,
  'aal1 admin reads no one else''s subscription');
SELECT is_empty($$SELECT 1 FROM public.feedback WHERE description = 'sw509 feedback'$$,
  'aal1 admin reads no one else''s feedback');

-- A passkey entry in amr no longer counts as the second factor (SW-483).
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1","amr":[{"method":"passkey","timestamp":1}]}';
SELECT ok(NOT public.is_strong_admin(), 'aal1 admin with a passkey amr is not a strong admin');
SELECT is_empty('SELECT 1 FROM public.alert_events', 'passkey-only admin reads no alert events');

-- Admin with a TOTP-verified session (aal2), code entered just now ------------
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', jsonb_build_array(pg_temp.totp()));

SELECT ok(public.is_strong_admin(), 'aal2 admin is a strong admin');
SELECT results_eq($$SELECT message FROM public.alert_events WHERE rule_id = 'sw509.rule'$$,
  ARRAY['sw509 alert'], 'aal2 admin reads alert events');
SELECT results_eq($$SELECT title FROM public.backup_events WHERE dedupe_key = 'sw509-backup-1'$$,
  ARRAY['sw509 backup'], 'aal2 admin reads backup events');
SELECT results_eq($$SELECT event_type FROM public.platform_events WHERE event_type = 'swtest.admin_access'$$,
  ARRAY['swtest.admin_access'], 'aal2 admin reads platform events');
SELECT results_eq($$SELECT description FROM public.feedback WHERE description = 'sw509 feedback'$$,
  ARRAY['sw509 feedback'], 'aal2 admin reads everyone''s feedback');
SELECT results_eq(
  $$WITH u AS (UPDATE public.user_subscriptions SET status = 'past_due' WHERE plan_id = 'sw509_plan' RETURNING status) SELECT status FROM u$$,
  ARRAY['past_due'], 'aal2 admin can change another user''s subscription');

-- How old the code may be ------------------------------------------------------
-- now() stands still inside this transaction, so the limit can be hit exactly.
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2',
  jsonb_build_array(pg_temp.totp(interval '12 hours' - interval '1 second')));
SELECT ok(public.is_strong_admin(), 'a code entered a second less than 12 hours ago still counts');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2',
  jsonb_build_array(pg_temp.totp(interval '12 hours')));
SELECT ok(NOT public.is_strong_admin(), 'a code entered 12 hours ago no longer counts');

-- The Twitch sign-in is recent, the code is not.
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', jsonb_build_array(
  jsonb_build_object('method', 'oauth', 'timestamp', floor(extract(epoch FROM now()))),
  pg_temp.totp(interval '13 hours')));
SELECT ok(NOT public.is_strong_admin(), 'aal2 admin with an old code is not a strong admin');
SELECT is_empty('SELECT 1 FROM public.alert_events', 'aal2 admin with an old code reads no alert events');
SELECT is_empty('SELECT 1 FROM public.platform_events', 'aal2 admin with an old code reads no platform events');
SELECT is_empty($$SELECT 1 FROM public.feedback WHERE description = 'sw509 feedback'$$,
  'aal2 admin with an old code reads no one else''s feedback');
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_subscriptions SET status = 'active' WHERE plan_id = 'sw509_plan' RETURNING 1) SELECT * FROM u$$,
  'aal2 admin with an old code cannot change another user''s subscription');

-- Entering a code again moves the time forward, and the session is strong again.
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', jsonb_build_array(
  pg_temp.totp(), jsonb_build_object('method', 'oauth', 'timestamp', floor(extract(epoch FROM now() - interval '13 hours')))));
SELECT ok(public.is_strong_admin(), 'a new code makes an old session strong again');

-- A token that doesn't say when the code was entered ----------------------------
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2');
SELECT ok(NOT public.is_strong_admin(), 'aal2 without amr is not a strong admin');
SELECT is_empty('SELECT 1 FROM public.alert_events', 'aal2 admin without amr reads no alert events');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', jsonb_build_array(
  jsonb_build_object('method', 'oauth', 'timestamp', floor(extract(epoch FROM now())))));
SELECT ok(NOT public.is_strong_admin(), 'aal2 without a totp entry is not a strong admin');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', '[{"method":"totp"}]');
SELECT ok(NOT public.is_strong_admin(), 'a totp entry without a time does not count');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', '[{"method":"totp","timestamp":"soon"}]');
SELECT ok(NOT public.is_strong_admin(), 'a totp entry whose time is not a number does not count');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', '[{"method":"totp","timestamp":null}]');
SELECT ok(NOT public.is_strong_admin(), 'a totp entry whose time is null does not count');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', '["totp"]');
SELECT ok(NOT public.is_strong_admin(), 'amr as a list of names does not count');

SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal2', '"totp"');
SELECT ok(NOT public.is_strong_admin(), 'amr that is not a list does not count');

-- A recent code does not make up for the level.
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000a1', 'aal1', jsonb_build_array(pg_temp.totp()));
SELECT ok(NOT public.is_strong_admin(), 'aal1 admin with a totp entry is not a strong admin');

-- Signed-in user without the admin role, even at aal2 ------------------------
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000b1', 'aal2', jsonb_build_array(pg_temp.totp()));

SELECT ok(NOT public.is_strong_admin(), 'non-admin at aal2 is not a strong admin');
SELECT is_empty('SELECT 1 FROM public.alert_events', 'non-admin reads no alert events');
SELECT is_empty('SELECT 1 FROM public.platform_events', 'non-admin reads no platform events');
SELECT results_eq($$SELECT plan_id FROM public.user_subscriptions$$,
  ARRAY['sw509_plan'], 'non-admin reads only their own subscription');
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_subscriptions SET status = 'active' WHERE plan_id = 'sw509_plan' RETURNING 1) SELECT * FROM u$$,
  'non-admin cannot change their own subscription');

RESET ROLE;

-- users.role is not an admin flag (20261028130100) ----------------------------
UPDATE public.users SET role = 'admin' WHERE id = '50900000-0000-4000-8000-0000000000b1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.signed_in('50900000-0000-4000-8000-0000000000b1', 'aal2', jsonb_build_array(pg_temp.totp()));
SELECT ok(NOT public.is_strong_admin(), 'users.role = admin does not make a strong admin');
SELECT throws_ok($$UPDATE public.users SET role = 'admin' WHERE id = '50900000-0000-4000-8000-0000000000b1'$$,
  '42501', NULL, 'a user cannot write their own users row');
RESET ROLE;

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.alert_events', '42501', NULL, 'anon reads no alert events');
SELECT throws_ok('SELECT 1 FROM public.user_subscriptions', '42501', NULL, 'anon reads no subscriptions');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
