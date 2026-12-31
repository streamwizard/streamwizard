-- admin_find_users: the filters and the search of web-admin's user list (20270314144500).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

-- Anna pays and has Twitch, Bert has Discord and an ended plan, Cleo is an admin without links.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('87220000-0000-4000-8000-0000000000a1', 'anna@find.test', '{"provider":"email"}', '{}'),
  ('87220000-0000-4000-8000-0000000000b1', 'bert@find.test', '{"provider":"email"}', '{}'),
  ('87220000-0000-4000-8000-0000000000c1', 'cleo@find.test', '{"provider":"email"}', '{}');
UPDATE public.users SET name = 'Anna_Find' WHERE id = '87220000-0000-4000-8000-0000000000a1';
UPDATE public.users SET name = 'Bert, Find' WHERE id = '87220000-0000-4000-8000-0000000000b1';
UPDATE public.users SET name = 'Cleo Find' WHERE id = '87220000-0000-4000-8000-0000000000c1';
INSERT INTO public.user_roles (user_id, role) VALUES ('87220000-0000-4000-8000-0000000000c1', 'admin');
INSERT INTO public.integrations (user_id) VALUES
  ('87220000-0000-4000-8000-0000000000a1'), ('87220000-0000-4000-8000-0000000000b1')
  ON CONFLICT DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id)
  VALUES ('87220000-0000-4000-8000-0000000000a1', 'FindStreamer', '9587220001');
INSERT INTO public.integrations_discord (user_id, discord_username, discord_user_id)
  VALUES ('87220000-0000-4000-8000-0000000000b1', 'find.chatter', '9587220002');
INSERT INTO public.products (id, name) VALUES ('find_test', 'Find test');
INSERT INTO public.plans (id, product_id, name) VALUES ('find_test', 'find_test', 'Find test');
INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end) VALUES
  ('87220000-0000-4000-8000-0000000000a1', 'find_test', 'active', now() + interval '1 day'),
  ('87220000-0000-4000-8000-0000000000b1', 'find_test', 'active', now() - interval '1 day');

-- The names it finds of these three; the database may hold other users.
CREATE FUNCTION pg_temp.found(filter text DEFAULT NULL, search text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(left(name, 4), ' ' ORDER BY name), '')
    FROM public.admin_find_users(filter, search) WHERE id::text LIKE '87220000-0000-4000-8000-%';
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

SELECT is(pg_temp.found(), 'Anna Bert Cleo', 'everybody without a filter');
SELECT is(pg_temp.found('paying'), 'Anna', 'who has a plan now, not one that ended');
SELECT is(pg_temp.found('admin'), 'Cleo', 'the admins');
SELECT is(pg_temp.found('discord'), 'Bert', 'who linked Discord');
SELECT is(pg_temp.found('no_twitch'), 'Bert Cleo', 'who has no Twitch');
SELECT is(pg_temp.found('something_else'), '', 'nobody for a filter that does not exist');
SELECT is(pg_temp.found(search => 'BERT@find'), 'Bert', 'a part of the email address');
SELECT is(pg_temp.found(search => 'a_f'), 'Anna', 'a part of the name, letter for letter');
SELECT is(pg_temp.found(search => 'findstream'), 'Anna', 'a part of the Twitch name');
SELECT is(pg_temp.found(search => 'find.chat'), 'Bert', 'a part of the Discord name');
SELECT is(
  pg_temp.found(search => '9587220001') || ' ' || pg_temp.found(search => '9587220002') || ' ' || pg_temp.found(search => '87220000-0000-4000-8000-0000000000C1'),
  'Anna Bert Cleo', 'a whole Twitch, Discord or account id');
SELECT is(pg_temp.found('no_twitch', 'anna'), '', 'a filter and a search together');
RESET ROLE;

SELECT ok(has_function_privilege('service_role', 'public.admin_find_users(text,text)', 'EXECUTE'), 'web-admin''s service role calls it');
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.admin_find_users(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.admin_find_users(text,text)', 'EXECUTE'), 'signed-in users and visitors do not');

SELECT * FROM finish();
ROLLBACK;
