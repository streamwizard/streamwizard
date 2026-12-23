-- list_live_auth_sessions: which sign-in sessions still exist, for ws-server's
-- round over open dashboard sockets (20270222110000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e550000-0000-4000-8000-0000000000a1', 'live-session@test.local', '{"provider":"email"}', '{}');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after) VALUES
  ('5e550000-0000-4000-8000-0000000000b1', '5e550000-0000-4000-8000-0000000000a1', now(), now(), NULL),
  ('5e550000-0000-4000-8000-0000000000b2', '5e550000-0000-4000-8000-0000000000a1', now(), now(), now() + interval '1 hour'),
  ('5e550000-0000-4000-8000-0000000000b3', '5e550000-0000-4000-8000-0000000000a1', now(), now(), now() - interval '1 minute'),
  ('5e550000-0000-4000-8000-0000000000b4', '5e550000-0000-4000-8000-0000000000a1', now(), now(), NULL);

SET LOCAL ROLE service_role;
SELECT results_eq(
  $$SELECT * FROM public.list_live_auth_sessions(ARRAY[
      '5e550000-0000-4000-8000-0000000000b1', '5e550000-0000-4000-8000-0000000000b2',
      '5e550000-0000-4000-8000-0000000000b3', '5e550000-0000-4000-8000-0000000000ff']::uuid[]) ORDER BY 1$$,
  ARRAY['5e550000-0000-4000-8000-0000000000b1', '5e550000-0000-4000-8000-0000000000b2']::uuid[],
  'only the asked sessions that exist and have not ended');
RESET ROLE;

DELETE FROM auth.sessions WHERE id = '5e550000-0000-4000-8000-0000000000b1';
SET LOCAL ROLE service_role;
SELECT is_empty(
  $$SELECT * FROM public.list_live_auth_sessions(ARRAY['5e550000-0000-4000-8000-0000000000b1']::uuid[])$$,
  'a session is gone after signing out');
SELECT is_empty(
  $$SELECT * FROM public.list_live_auth_sessions('{}'::uuid[])$$,
  'asking for none gives none');
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT * FROM public.list_live_auth_sessions(ARRAY['5e550000-0000-4000-8000-0000000000b2']::uuid[])$$,
  '42501', NULL, 'a signed-in user cannot ask');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$SELECT * FROM public.list_live_auth_sessions(ARRAY['5e550000-0000-4000-8000-0000000000b2']::uuid[])$$,
  '42501', NULL, 'a visitor cannot ask');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
