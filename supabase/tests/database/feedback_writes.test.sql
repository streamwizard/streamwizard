-- feedback: a user reads their own rows, a strong-session admin reads all of
-- them, and only the server writes (20261231150000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d100000-0000-4000-8000-0000000000a1', 'sw-feedback-a@test.local', '{"provider":"email"}', '{}'),
  ('5d100000-0000-4000-8000-0000000000b1', 'sw-feedback-b@test.local', '{"provider":"email"}', '{}'),
  ('5d100000-0000-4000-8000-0000000000c1', 'sw-feedback-admin@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('5d100000-0000-4000-8000-0000000000c1', 'admin');
INSERT INTO public.feedback (user_id, category, priority, title, description) VALUES
  ('5d100000-0000-4000-8000-0000000000a1', 'bug', 'low', 'From A', 'sw feedback from a'),
  ('5d100000-0000-4000-8000-0000000000b1', 'bug', 'low', 'From B', 'sw feedback from b');

SELECT ok(NOT has_table_privilege('authenticated', 'public.feedback', 'INSERT, UPDATE, DELETE'),
  'signed-in users hold no write privilege on feedback');
SELECT ok(NOT has_table_privilege('anon', 'public.feedback', 'SELECT, INSERT, UPDATE, DELETE'),
  'anon holds no privilege on feedback');
SELECT is_empty($$SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'feedback' AND cmd <> 'SELECT'$$,
  'feedback has no write policy');

-- User A ---------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5d100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT title FROM public.feedback WHERE description LIKE 'sw feedback%'$$, ARRAY['From A'],
  'a user reads their own feedback and no one else''s');
SELECT throws_ok(
  $$INSERT INTO public.feedback (user_id, category, priority, title, description)
    VALUES ('5d100000-0000-4000-8000-0000000000a1', 'bug', 'low', 'Direct', 'sw feedback sent directly')$$,
  '42501', NULL, 'a user cannot insert feedback directly, even as themselves');
SELECT throws_ok($$UPDATE public.feedback SET title = 'edited'$$,
  '42501', NULL, 'a user cannot edit feedback');
SELECT throws_ok($$DELETE FROM public.feedback$$,
  '42501', NULL, 'a user cannot delete feedback');

-- A strong-session admin --------------------------------------------------------------------
-- The session carries the TOTP entry an aal2 token has, verified just now.
DO $claims$ BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'sub', '5d100000-0000-4000-8000-0000000000c1', 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', floor(extract(epoch FROM now()))))
  )::text, true);
END $claims$;

SELECT results_eq($$SELECT title FROM public.feedback WHERE description LIKE 'sw feedback%' ORDER BY title$$,
  ARRAY['From A', 'From B'], 'a strong-session admin reads everyone''s feedback');
SELECT throws_ok($$UPDATE public.feedback SET status = status$$,
  '42501', NULL, 'an admin session cannot edit feedback directly');
SELECT throws_ok($$DELETE FROM public.feedback$$,
  '42501', NULL, 'an admin session cannot delete feedback directly');

-- Signed out -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok($$SELECT 1 FROM public.feedback$$, '42501', NULL, 'anon cannot read feedback');

-- The server -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';

SELECT lives_ok(
  $$INSERT INTO public.feedback (user_id, category, priority, title, description)
    VALUES ('5d100000-0000-4000-8000-0000000000a1', 'bug', 'low', 'Via server', 'sw feedback through the server')$$,
  'the server stores feedback');
SELECT lives_ok($$UPDATE public.feedback SET title = 'Via server, edited' WHERE description = 'sw feedback through the server'$$,
  'the server edits feedback');
SELECT lives_ok($$DELETE FROM public.feedback WHERE description = 'sw feedback through the server'$$,
  'the server deletes feedback');

SELECT * FROM finish();
ROLLBACK;
