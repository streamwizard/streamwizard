-- How often commands are used (20270316100000): the bots add to it, the owner
-- reads only their own, and it stays 13 months, also without the command.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0340000-0000-4000-8000-0000000000a1', 'command-uses-a@test.local', '{"provider":"email"}', '{}'),
  ('c0340000-0000-4000-8000-0000000000b1', 'command-uses-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.chat_commands (id, user_id, names, answer) VALUES
  ('c0340000-0000-4000-8000-0000000000a2', 'c0340000-0000-4000-8000-0000000000a1', '{socials,links}', 'x'),
  ('c0340000-0000-4000-8000-0000000000b2', 'c0340000-0000-4000-8000-0000000000b1', '{theirs}', 'x');

CREATE FUNCTION pg_temp.used(p_command text, p_platform text, p_days_ago integer, p_uses integer) RETURNS void LANGUAGE sql AS $$
  SELECT public.add_chat_command_uses(jsonb_build_array(jsonb_build_object(
    'command_id', 'c0340000-0000-4000-8000-0000000000' || p_command, 'platform', p_platform,
    'day', (now() AT TIME ZONE 'utc')::date - p_days_ago, 'uses', p_uses)));
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT pg_temp.used('a2', 'twitch', 0, 3)$$, 'a bot saves what it counted');
SELECT lives_ok($$SELECT pg_temp.used('a2', 'twitch', 0, 4)$$, 'and adds to it later that day');
SELECT results_eq($$SELECT name, uses FROM public.chat_command_uses WHERE command_id = 'c0340000-0000-4000-8000-0000000000a2'$$,
  $$VALUES ('socials', 7)$$, 'one row per day, with the first name');
SELECT lives_ok($$SELECT pg_temp.used('ff', 'twitch', 0, 1)$$, 'a command that was just deleted is no error');
SELECT is((SELECT count(*)::int FROM public.chat_command_uses WHERE command_id = 'c0340000-0000-4000-8000-0000000000ff'), 0, 'and is left out');
SELECT pg_temp.used('a2', 'discord', 5, 10);
SELECT pg_temp.used('a2', 'twitch', 40, 100);
SELECT pg_temp.used('a2', 'twitch', 380, 1000);
SELECT pg_temp.used('a2', 'twitch', 430, 5000);
SELECT pg_temp.used('b2', 'twitch', 0, 9);

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0340000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq($$SELECT last_year, last_month FROM public.count_chat_command_uses('c0340000-0000-4000-8000-0000000000a1')$$,
  $$VALUES (117::bigint, 17::bigint)$$, 'the owner sees a year and a month, of both platforms');
SELECT is_empty($$SELECT 1 FROM public.count_chat_command_uses('c0340000-0000-4000-8000-0000000000b1')$$, 'nothing of somebody else');
SELECT is((SELECT count(DISTINCT user_id)::int FROM public.chat_command_uses), 1, 'also not in the table');
SELECT throws_ok($$SELECT public.add_chat_command_uses('[]')$$, '42501', NULL, 'only a bot adds to it');
SELECT throws_ok($$UPDATE public.chat_command_uses SET uses = 1$$, '42501', NULL, 'the owner can''t change it');
SELECT lives_ok($$DELETE FROM public.chat_commands WHERE id = 'c0340000-0000-4000-8000-0000000000a2'$$, 'the owner deletes the command');

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT 1 FROM public.chat_command_uses$$, '42501', NULL, 'not for who is signed out');

RESET ROLE;
SELECT public.purge_chat_command_uses();
SELECT is((SELECT array_agg(uses ORDER BY day) FROM public.chat_command_uses WHERE user_id = 'c0340000-0000-4000-8000-0000000000a1'),
  '{1000,100,10,7}', 'without the command its days stay, up to 13 months');
DELETE FROM auth.users WHERE id = 'c0340000-0000-4000-8000-0000000000a1';
SELECT is_empty($$SELECT 1 FROM public.chat_command_uses WHERE user_id = 'c0340000-0000-4000-8000-0000000000a1'$$, 'and go with the account');

SELECT * FROM finish();
ROLLBACK;
