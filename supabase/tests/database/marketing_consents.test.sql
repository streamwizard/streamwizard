-- Marketing consent: the owner reads their own answer, only the service role
-- writes it (20261216120000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51600000-0000-4000-8000-0000000005a1', 'consent-a@test.local', '{"provider":"email"}', '{}'),
  ('51600000-0000-4000-8000-0000000005b1', 'consent-b@test.local', '{"provider":"email"}', '{}');
-- public.users rows come from the on_auth_user_created trigger.

-- Service role writes ------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version) VALUES
    ('51600000-0000-4000-8000-0000000005a1', true, 'dashboard_prompt', 'email-v1'),
    ('51600000-0000-4000-8000-0000000005b1', false, 'settings', 'email-v1')$$,
  'the service role records an answer');
SELECT throws_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version)
    VALUES ('51600000-0000-4000-8000-0000000005a1', true, 'somewhere', 'email-v1')
    ON CONFLICT (user_id) DO UPDATE SET source = excluded.source$$,
  '23514', NULL, 'an unknown source is refused');
SELECT lives_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version)
    VALUES ('51600000-0000-4000-8000-0000000005b1', false, 'email_unsubscribe', 'unsubscribe-link')
    ON CONFLICT (user_id) DO UPDATE SET source = excluded.source, wording_version = excluded.wording_version$$,
  'an unsubscribe link in an email is recorded as an answer');
RESET ROLE;

-- Owner --------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51600000-0000-4000-8000-0000000005a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT user_id FROM public.marketing_consents',
  ARRAY['51600000-0000-4000-8000-0000000005a1'::uuid], 'the owner reads only their own answer');
SELECT throws_ok(
  $$INSERT INTO public.marketing_consents (user_id, email_opt_in, source, wording_version)
    VALUES ('51600000-0000-4000-8000-0000000005a1', true, 'settings', 'email-v1')
    ON CONFLICT (user_id) DO UPDATE SET email_opt_in = true$$,
  '42501', NULL, 'the owner cannot write an answer directly');
SELECT throws_ok(
  $$UPDATE public.marketing_consents SET answered_at = now() - interval '1 year'$$,
  '42501', NULL, 'the owner cannot backdate an answer');
SELECT throws_ok(
  $$DELETE FROM public.marketing_consents$$,
  '42501', NULL, 'the owner cannot delete an answer');

-- Another signed-in user ---------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51600000-0000-4000-8000-0000000005b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty(
  $$SELECT 1 FROM public.marketing_consents WHERE user_id = '51600000-0000-4000-8000-0000000005a1'$$,
  'another user cannot read the owner''s answer');
RESET ROLE;

-- Visitors -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.marketing_consents', '42501', NULL, 'anon cannot read answers');
RESET ROLE;

-- Deleting the account deletes its answer ----------------------------------------
DELETE FROM public.users WHERE id = '51600000-0000-4000-8000-0000000005a1';
SELECT is_empty(
  $$SELECT 1 FROM public.marketing_consents WHERE user_id = '51600000-0000-4000-8000-0000000005a1'$$,
  'a deleted account takes its answer with it');
SELECT isnt_empty(
  $$SELECT 1 FROM public.marketing_consents WHERE user_id = '51600000-0000-4000-8000-0000000005b1'$$,
  'other accounts keep theirs');

SELECT * FROM finish();
ROLLBACK;
