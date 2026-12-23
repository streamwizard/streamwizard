-- Inactive account clean-up (20261222142000): what counts as activity, who is
-- left out, when a warning counts, the check right before a deletion, and that only the service role reaches any of it.
-- Streaming to an ingest key counts as activity too (20270105120000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(34);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data, created_at, last_sign_in_at) VALUES
  ('1a000000-0000-4000-8000-000000000001', 'inactive-old@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000002', 'inactive-signin@test.local', '{"provider":"email"}', '{}', '2021-01-01', now() - interval '1 day'),
  ('1a000000-0000-4000-8000-000000000003', 'inactive-session@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000004', 'inactive-streamer@test.local', '{"provider":"twitch"}',
   '{"provider_id":"1a00004","nickname":"inactive_streamer"}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000005', 'inactive-back@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000006', NULL, '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000007', 'inactive-stripe@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000008', 'inactive-grant@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000009', 'inactive-lapsed@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000010', 'inactive-ingest-key@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000011', 'inactive-ingest-session@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  -- No sign-up date stored. Its own id range, so the list checks below are about accounts 1 to 11.
  ('1a100000-0000-4000-8000-000000000012', 'inactive-undated@test.local', '{"provider":"email"}', '{}', NULL, '2022-01-01');

-- 7 pays (renewal not processed yet), 8 has an admin grant, 9 had one that lapsed.
INSERT INTO public.products (id, name) VALUES ('inactive_test', 'Inactive test');
INSERT INTO public.plans (id, product_id, name) VALUES ('inactive_test_plan', 'inactive_test', 'Inactive test plan');
INSERT INTO public.user_subscriptions (user_id, plan_id, status, stripe_subscription_id, current_period_end, granted_by) VALUES
  ('1a000000-0000-4000-8000-000000000007', 'inactive_test_plan', 'active', 'sub_inactive_test', now() - interval '1 hour', NULL),
  ('1a000000-0000-4000-8000-000000000008', 'inactive_test_plan', 'active', NULL, NULL, '1a000000-0000-4000-8000-000000000002'),
  ('1a000000-0000-4000-8000-000000000009', 'inactive_test_plan', 'active', NULL, now() - interval '1 day', '1a000000-0000-4000-8000-000000000002');

INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES
  ('1a000000-0000-4000-8000-0000000000f3', '1a000000-0000-4000-8000-000000000003', '2022-01-01', now() - interval '2 days');

-- The sign-up trigger links Twitch id 1a00004 to account 4.
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, stream_started_at)
  VALUES ('1a00004', 'inactive_streamer', now() - interval '3 days');

-- 10 streamed to an ingest key 3 days ago: the key remembers it, the session row is gone.
-- 11 has a session that started 5 days ago on a key that was never stamped.
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key, last_used_at) VALUES
  ('1a000000-0000-4000-8000-0000000000e0', '1a000000-0000-4000-8000-000000000010', 'swtest-inactive-10', now() - interval '3 days'),
  ('1a000000-0000-4000-8000-0000000000e1', '1a000000-0000-4000-8000-000000000011', 'swtest-inactive-11', NULL);
INSERT INTO public.ingest_sessions (user_id, key_id, protocol, started_at, ended_at) VALUES
  ('1a000000-0000-4000-8000-000000000011', '1a000000-0000-4000-8000-0000000000e1', 'srt', now() - interval '5 days', now() - interval '5 days');
-- 10 was warned a month ago and is past its date, but streamed since.
INSERT INTO public.account_inactivity_warnings (user_id, claimed_at, sent_at, deletion_due_at)
  VALUES ('1a000000-0000-4000-8000-000000000010', now() - interval '31 days', now() - interval '31 days', now() - interval '1 day');

-- Warned long ago, then came back (session refreshed after the warning).
INSERT INTO public.account_inactivity_warnings (user_id, claimed_at, sent_at, deletion_due_at)
  VALUES ('1a000000-0000-4000-8000-000000000005', '2022-06-01', '2022-06-01', '2022-07-15');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES
  ('1a000000-0000-4000-8000-0000000000f5', '1a000000-0000-4000-8000-000000000005', '2022-01-01', now());

-- Activity -------------------------------------------------------------------
SELECT is(
  public.account_last_activity('1a000000-0000-4000-8000-000000000001'), '2022-01-01'::timestamptz,
  'last sign-in counts');
SELECT ok(
  public.account_last_activity('1a000000-0000-4000-8000-000000000003') > now() - interval '3 days',
  'a session refresh counts');
SELECT ok(
  public.account_last_activity('1a000000-0000-4000-8000-000000000004') > now() - interval '4 days',
  'a stream counts');
SELECT is(
  public.account_last_activity('1a000000-0000-4000-8000-000000000010'), now() - interval '3 days',
  'streaming to an ingest key counts, also after its session row is gone');
SELECT is(
  public.account_last_activity('1a000000-0000-4000-8000-000000000011'), now() - interval '5 days',
  'the start of an ingest session counts');
SELECT ok(
  NOT public.inactive_account_is_due('1a000000-0000-4000-8000-000000000010', now() - interval '24 months'),
  'not due after streaming to an ingest key during the notice period');

-- Plans ----------------------------------------------------------------------
SELECT ok(public.account_has_plan('1a000000-0000-4000-8000-000000000007'), 'a paid plan counts');
SELECT ok(public.account_has_plan('1a000000-0000-4000-8000-000000000008'), 'an admin grant counts');
SELECT ok(NOT public.account_has_plan('1a000000-0000-4000-8000-000000000009'), 'a lapsed grant does not');
SELECT ok(NOT public.account_has_plan('1a000000-0000-4000-8000-000000000001'), 'no plan');

SELECT results_eq(
  $$SELECT user_id FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id::text LIKE '1a000000-%' ORDER BY user_id$$,
  $$VALUES ('1a000000-0000-4000-8000-000000000001'::uuid), ('1a000000-0000-4000-8000-000000000009'::uuid)$$,
  'only inactive accounts are listed: none with a plan, none without an email address');
SELECT results_eq(
  $$SELECT last_active_at FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id = '1a100000-0000-4000-8000-000000000012'$$,
  $$VALUES ('2022-01-01'::timestamptz)$$,
  'an account without a sign-up date is listed by its last sign-in');

-- Warnings -------------------------------------------------------------------
SELECT is(public.clear_stale_inactivity_warnings() >= 1, true, 'a warning older than the latest activity is cleared');
SELECT is_empty(
  $$SELECT 1 FROM public.account_inactivity_warnings WHERE user_id = '1a000000-0000-4000-8000-000000000005'$$,
  'the returning account has no warning left');
SELECT is_empty(
  $$SELECT 1 FROM public.account_inactivity_warnings WHERE user_id = '1a000000-0000-4000-8000-000000000010'$$,
  'an account that streamed to an ingest key after its warning has no warning left');

SELECT ok(public.claim_inactivity_warning('1a000000-0000-4000-8000-000000000001'), 'an account can be claimed');
SELECT ok(NOT public.claim_inactivity_warning('1a000000-0000-4000-8000-000000000001'), 'but not twice within the hour');
SELECT is_empty(
  $$SELECT 1 FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id = '1a000000-0000-4000-8000-000000000001' AND warned_at IS NOT NULL$$,
  'a claim without a sent email is not a warning');

-- A run stopped after the claim, long ago: still no deletion, and a later run
-- can take the account over.
UPDATE public.account_inactivity_warnings SET claimed_at = now() - interval '90 days'
  WHERE user_id = '1a000000-0000-4000-8000-000000000001';
SELECT ok(
  NOT public.inactive_account_is_due('1a000000-0000-4000-8000-000000000001', now() - interval '24 months'),
  'an account whose email was never sent is not due, however old the claim');
SELECT ok(public.claim_inactivity_warning('1a000000-0000-4000-8000-000000000001'), 'an old claim is taken over');

SELECT ok(
  public.confirm_inactivity_warning('1a000000-0000-4000-8000-000000000001', now() - interval '1 year'),
  'an accepted email makes it a warning');
SELECT results_eq(
  $$SELECT warned_at = now(), deletion_due_at = now() + interval '30 days'
    FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id = '1a000000-0000-4000-8000-000000000001'$$,
  $$VALUES (true, true)$$,
  'the full 30 days start when the email was accepted');
SELECT ok(
  NOT public.confirm_inactivity_warning('1a000000-0000-4000-8000-000000000001', now() + interval '1 year'),
  'a sent warning is not changed');
SELECT is(public.clear_stale_inactivity_warnings(), 0, 'a current warning stays');
SELECT throws_ok(
  $$INSERT INTO public.account_inactivity_warnings (user_id, sent_at, deletion_due_at)
    VALUES ('1a000000-0000-4000-8000-000000000003', now(), now())$$,
  '23514', NULL, 'a warning always gives at least 30 days');

-- Right before the deletion --------------------------------------------------
SELECT ok(
  NOT public.inactive_account_is_due('1a000000-0000-4000-8000-000000000001', now() - interval '24 months'),
  'not due during the notice period');
UPDATE public.account_inactivity_warnings
  SET claimed_at = now() - interval '31 days', sent_at = now() - interval '31 days', deletion_due_at = now() - interval '1 day'
  WHERE user_id = '1a000000-0000-4000-8000-000000000001';
SELECT ok(
  public.inactive_account_is_due('1a000000-0000-4000-8000-000000000001', now() - interval '24 months'),
  'due after the notice period');

INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('1a000000-0000-4000-8000-000000000001', 'inactive_test_plan', 'active');
SELECT ok(
  NOT public.inactive_account_is_due('1a000000-0000-4000-8000-000000000001', now() - interval '24 months'),
  'not due with a plan');
DELETE FROM public.user_subscriptions WHERE user_id = '1a000000-0000-4000-8000-000000000001';

UPDATE auth.users SET last_sign_in_at = now() - interval '5 days' WHERE id = '1a000000-0000-4000-8000-000000000001';
SELECT ok(
  NOT public.inactive_account_is_due('1a000000-0000-4000-8000-000000000001', now() - interval '24 months'),
  'not due after coming back during the notice period');

-- Deletion reason ------------------------------------------------------------
SELECT public.delete_user_data('1a00004', 'inactive');
SELECT results_eq(
  $$SELECT payload->>'reason' FROM public.platform_events
    WHERE event_type = 'user.deleted' AND subject_user_id = '1a000000-0000-4000-8000-000000000004'$$,
  ARRAY['inactive'],
  'delete_user_data records the inactive reason');

-- Access ---------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"1a000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$SELECT * FROM public.list_inactive_accounts(now(), 10)$$, '42501', NULL,
  'a signed-in user cannot list inactive accounts');
SELECT throws_ok($$SELECT * FROM public.account_inactivity_warnings$$, '42501', NULL,
  'a signed-in user cannot read warnings');
SELECT throws_ok($$SELECT public.confirm_inactivity_warning('1a000000-0000-4000-8000-000000000001', now())$$, '42501', NULL,
  'a signed-in user cannot record a warning');
RESET ROLE;

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT public.clear_stale_inactivity_warnings()$$, '42501', NULL,
  'anon cannot clear warnings');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
