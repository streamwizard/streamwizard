-- A user holds a role once (20261231180100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5a300000-0000-4000-8000-0000000000a1', 'sw-roles-a@test.local', '{"provider":"email"}', '{}'),
  ('5a300000-0000-4000-8000-0000000000b1', 'sw-roles-b@test.local', '{"provider":"email"}', '{}');

SELECT ok((SELECT i.indisunique AND i.indisvalid FROM pg_index i
    WHERE i.indexrelid = 'public.user_roles_user_id_role_key'::regclass),
  'user_roles has a valid unique index on (user_id, role)');

-- The server, as web-admin grants a role ------------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';

SELECT lives_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('5a300000-0000-4000-8000-0000000000a1', 'admin')$$,
  'a user is given the admin role');
SELECT throws_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('5a300000-0000-4000-8000-0000000000a1', 'admin')$$,
  '23505', NULL, 'the same role cannot be given to the same user twice');
SELECT lives_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('5a300000-0000-4000-8000-0000000000a1', 'smp_admin')$$,
  'the same user can hold a second, different role');
SELECT lives_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('5a300000-0000-4000-8000-0000000000b1', 'admin')$$,
  'another user can hold the same role');
SELECT lives_ok(
  $$DELETE FROM public.user_roles WHERE user_id = '5a300000-0000-4000-8000-0000000000a1' AND role = 'admin';
    INSERT INTO public.user_roles (user_id, role) VALUES ('5a300000-0000-4000-8000-0000000000a1', 'admin')$$,
  'a role that was removed can be given again');

SELECT * FROM finish();
ROLLBACK;
