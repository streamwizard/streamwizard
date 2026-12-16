-- Inactive account clean-up (20261216213000): what counts as activity, stale
-- warnings, and that only the service role reaches any of it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data, created_at, last_sign_in_at) VALUES
  ('1a000000-0000-4000-8000-000000000001', 'inactive-old@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000002', 'inactive-signin@test.local', '{"provider":"email"}', '{}', '2021-01-01', now() - interval '1 day'),
  ('1a000000-0000-4000-8000-000000000003', 'inactive-session@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000004', 'inactive-streamer@test.local', '{"provider":"twitch"}',
   '{"provider_id":"1a00004","nickname":"inactive_streamer"}', '2021-01-01', '2022-01-01'),
  ('1a000000-0000-4000-8000-000000000005', 'inactive-back@test.local', '{"provider":"email"}', '{}', '2021-01-01', '2022-01-01');

INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES
  ('1a000000-0000-4000-8000-0000000000f3', '1a000000-0000-4000-8000-000000000003', '2022-01-01', now() - interval '2 days');

-- The sign-up trigger links Twitch id 1a00004 to account 4.
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, stream_started_at)
  VALUES ('1a00004', 'inactive_streamer', now() - interval '3 days');

-- Warned long ago, then came back (session refreshed after the warning).
INSERT INTO public.account_inactivity_warnings (user_id, warned_at, deletion_due_at, email_sent)
  VALUES ('1a000000-0000-4000-8000-000000000005', '2022-06-01', '2022-07-15', true);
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

SELECT results_eq(
  $$SELECT user_id FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id::text LIKE '1a000000-%'$$,
  $$VALUES ('1a000000-0000-4000-8000-000000000001'::uuid)$$,
  'only the account with no sign-in, session or stream is listed');

-- Warnings -------------------------------------------------------------------
SELECT is(public.clear_stale_inactivity_warnings() >= 1, true, 'a warning older than the latest activity is cleared');
SELECT is_empty(
  $$SELECT 1 FROM public.account_inactivity_warnings WHERE user_id = '1a000000-0000-4000-8000-000000000005'$$,
  'the returning account has no warning left');

INSERT INTO public.account_inactivity_warnings (user_id, deletion_due_at, email_sent)
  VALUES ('1a000000-0000-4000-8000-000000000001', now() + interval '30 days', true);
SELECT results_eq(
  $$SELECT warned_at IS NOT NULL FROM public.list_inactive_accounts(now() - interval '23 months', 100000)
    WHERE user_id = '1a000000-0000-4000-8000-000000000001'$$,
  ARRAY[true],
  'a current warning is listed with the account');
SELECT is(public.clear_stale_inactivity_warnings(), 0, 'a current warning stays');
SELECT throws_ok(
  $$INSERT INTO public.account_inactivity_warnings (user_id, deletion_due_at, email_sent)
    VALUES ('1a000000-0000-4000-8000-000000000003', now(), true)$$,
  '23514', NULL, 'a warning always gives at least 30 days');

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
RESET ROLE;

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT public.clear_stale_inactivity_warnings()$$, '42501', NULL,
  'anon cannot clear warnings');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
