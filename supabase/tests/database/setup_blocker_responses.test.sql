-- setup_blocker_responses: each account reads and writes only its own answer
-- (20261216090000). Nobody deletes a row by hand; it goes with the account.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51600000-0000-4000-8000-0000000000a1', 'setup-blocker-a@test.local', '{"provider":"email"}', '{}'),
  ('51600000-0000-4000-8000-0000000000b1', 'setup-blocker-b@test.local', '{"provider":"email"}', '{}');

-- Owner ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.setup_blocker_responses (user_id, dismiss_count, last_dismissed_at)
  VALUES ('51600000-0000-4000-8000-0000000000a1', 1, now())$$,
  'the owner records a dismissal');
SELECT lives_ok($$UPDATE public.setup_blocker_responses
  SET answer = 'other', details = 'My PC is too slow for OBS', answered_at = now()
  WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  'the owner answers');
SELECT results_eq('SELECT answer FROM public.setup_blocker_responses', ARRAY['other'],
  'the owner reads their answer');
SELECT throws_ok($$UPDATE public.setup_blocker_responses SET answer = 'free pizza', answered_at = now()
  WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'only the listed answers are accepted');
SELECT throws_ok($$UPDATE public.setup_blocker_responses SET details = repeat('x', 301)
  WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'details are capped at 300 characters');
SELECT throws_ok($$UPDATE public.setup_blocker_responses SET answered_at = null
  WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  '23514', NULL, 'an answer always has a time');
SELECT throws_ok($$UPDATE public.setup_blocker_responses SET user_id = '51600000-0000-4000-8000-0000000000b1'
  WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  '42501', NULL, 'the owner cannot move their row to another account');
SELECT throws_ok($$DELETE FROM public.setup_blocker_responses WHERE user_id = '51600000-0000-4000-8000-0000000000a1'$$,
  '42501', NULL, 'the owner cannot delete the row');

-- Another signed-in user -------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51600000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';

SELECT is_empty('SELECT 1 FROM public.setup_blocker_responses', 'another user reads none of A''s answer');
SELECT is_empty(
  $$WITH u AS (UPDATE public.setup_blocker_responses SET answer = 'no_time'
    WHERE user_id = '51600000-0000-4000-8000-0000000000a1' RETURNING 1) SELECT * FROM u$$,
  'another user cannot change A''s answer');
SELECT throws_ok($$INSERT INTO public.setup_blocker_responses (user_id) VALUES ('51600000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'another user cannot write a row for A');
RESET ROLE;

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.setup_blocker_responses', '42501', NULL, 'anon cannot read answers');
SELECT throws_ok($$INSERT INTO public.setup_blocker_responses (user_id) VALUES ('51600000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'anon cannot write answers');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
