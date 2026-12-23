-- Marketing consent history (20270220120000): every answer saved in
-- marketing_consents is appended to marketing_consent_events by the database.
-- The rows are server-only, never changed, and go with the account.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52800000-0000-4000-8000-0000000000a1', 'history-a@test.local', '{"provider":"email"}', '{}'),
  ('52800000-0000-4000-8000-0000000000b1', 'history-b@test.local', '{"provider":"email"}', '{}');
-- public.users rows come from the on_auth_user_created trigger.

-- Each saved answer becomes a row ---------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version, answered_at) VALUES
    ('52800000-0000-4000-8000-0000000000a1', true, 'dashboard_prompt', 'email-v1', '2026-01-01T10:00:00Z'),
    ('52800000-0000-4000-8000-0000000000b1', false, 'settings', 'email-v1', '2026-01-01T11:00:00Z')$$,
  'the service role saves a first answer');
SELECT results_eq(
  $$SELECT email_opt_in, source, wording_version, answered_at FROM public.marketing_consent_events
    WHERE user_id = '52800000-0000-4000-8000-0000000000a1'$$,
  $$VALUES (true, 'dashboard_prompt'::text, 'email-v1'::text, '2026-01-01T10:00:00Z'::timestamptz)$$,
  'the first answer is on record with its time, source and wording');

-- The way the apps save: an upsert on the account's row.
SELECT lives_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version, answered_at)
    VALUES ('52800000-0000-4000-8000-0000000000a1', false, 'email_unsubscribe', 'unsubscribe-link', '2026-02-01T10:00:00Z')
    ON CONFLICT (user_id) DO UPDATE SET email_opt_in = excluded.email_opt_in, source = excluded.source,
      wording_version = excluded.wording_version, answered_at = excluded.answered_at$$,
  'the service role saves a changed answer');
SELECT results_eq(
  $$SELECT email_opt_in, source, answered_at FROM public.marketing_consent_events
    WHERE user_id = '52800000-0000-4000-8000-0000000000a1' ORDER BY id$$,
  $$VALUES (true, 'dashboard_prompt'::text, '2026-01-01T10:00:00Z'::timestamptz),
           (false, 'email_unsubscribe', '2026-02-01T10:00:00Z')$$,
  'the earlier answer stays on record next to the new one');
SELECT results_eq(
  $$SELECT email_opt_in FROM public.marketing_consents WHERE user_id = '52800000-0000-4000-8000-0000000000a1'$$,
  ARRAY[false], 'the account''s row holds the current answer');

-- The same answer given again at a later time is an answer too.
UPDATE public.marketing_consents SET answered_at = '2026-03-01T10:00:00Z'
  WHERE user_id = '52800000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.marketing_consent_events WHERE user_id = '52800000-0000-4000-8000-0000000000a1'),
  3::bigint, 'answering the same again is recorded');
-- A write that changes nothing about the answer is not.
UPDATE public.marketing_consents SET created_at = created_at
  WHERE user_id = '52800000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.marketing_consent_events WHERE user_id = '52800000-0000-4000-8000-0000000000a1'),
  3::bigint, 'a write that leaves the answer as it was adds nothing');
SELECT is((SELECT count(*) FROM public.marketing_consent_events WHERE user_id = '52800000-0000-4000-8000-0000000000b1'),
  1::bigint, 'another account''s history is its own');

-- Never changed ----------------------------------------------------------------------
SELECT throws_ok(
  $$UPDATE public.marketing_consent_events SET email_opt_in = true WHERE user_id = '52800000-0000-4000-8000-0000000000b1'$$,
  'P0001', 'marketing consent events are never changed', 'the service role cannot rewrite an answer on record');
RESET ROLE;
SELECT throws_ok(
  $$UPDATE public.marketing_consent_events SET answered_at = now() WHERE user_id = '52800000-0000-4000-8000-0000000000b1'$$,
  'P0001', 'marketing consent events are never changed', 'nor can the table owner');

-- Server only ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"52800000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok('SELECT 1 FROM public.marketing_consent_events', '42501', NULL, 'the owner cannot read the history directly');
SELECT throws_ok(
  $$INSERT INTO public.marketing_consent_events (user_id, email_opt_in, source, wording_version, answered_at)
    VALUES ('52800000-0000-4000-8000-0000000000a1', true, 'settings', 'email-v1', now())$$,
  '42501', NULL, 'the owner cannot add an answer to the history');
SELECT throws_ok('DELETE FROM public.marketing_consent_events', '42501', NULL, 'the owner cannot delete from the history');
SELECT results_eq('SELECT user_id FROM public.marketing_consents',
  ARRAY['52800000-0000-4000-8000-0000000000a1'::uuid], 'the owner still reads their current answer');
RESET ROLE;

SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.marketing_consent_events', '42501', NULL, 'anon cannot read the history');
RESET ROLE;

SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.marketing_consent_events'::regclass), 'row level security is on');
SELECT is((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'marketing_consent_events'), 0::bigint,
  'no policy opens the table');

-- Deleting the account deletes its history -------------------------------------------
DELETE FROM public.users WHERE id = '52800000-0000-4000-8000-0000000000a1';
SELECT is_empty(
  $$SELECT 1 FROM public.marketing_consent_events WHERE user_id = '52800000-0000-4000-8000-0000000000a1'$$,
  'a deleted account takes its history with it');
SELECT isnt_empty(
  $$SELECT 1 FROM public.marketing_consent_events WHERE user_id = '52800000-0000-4000-8000-0000000000b1'$$,
  'other accounts keep theirs');

SELECT * FROM finish();
ROLLBACK;
