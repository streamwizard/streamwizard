-- Chat commands (20270301100000): they stay with their owner, a name is there
-- once per streamer, and an account has at most 100.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0330000-0000-4000-8000-0000000000a1', 'chat-commands-a@test.local', '{"provider":"email"}', '{}'),
  ('c0330000-0000-4000-8000-0000000000b1', 'chat-commands-b@test.local', '{"provider":"email"}', '{}');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0330000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{socials,links}', 'Follow me')$$, 'the owner makes a command');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{links}', 'Again')$$, '23505', NULL, 'another name of a command is taken too');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{a,a}', 'Twice')$$, '23505', NULL, 'one command can''t have a name twice');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{Hi there}', 'x')$$, '23514', NULL, 'a name is one word in lower case');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{}', 'x')$$, '23514', NULL, 'a command has a name');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{empty}')$$, '23514', NULL, 'one of their own says something');
SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, builtin)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{uptime}', 'uptime')$$, 'a default command brings its own text');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, builtin)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{live}', 'uptime')$$, '23505', NULL, 'a default command is there once');
SELECT lives_ok($$UPDATE public.chat_commands SET names = '{socials}' WHERE 'links' = ANY (names)$$, 'a name can go');
SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{links}', 'Mine now')$$, 'and is free again');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000b1', '{theirs}', 'x')$$, '42501', NULL, 'not for somebody else');
SELECT throws_ok('SELECT 1 FROM public.chat_command_names', '42501', NULL, 'the list of names is not for signed-in callers');

SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  SELECT 'c0330000-0000-4000-8000-0000000000a1', ARRAY['n' || n], 'x' FROM generate_series(1, 98) n$$,
  '23514', NULL, 'at most 100 per account');

SET LOCAL "request.jwt.claims" TO '{"sub":"c0330000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT count(*) FROM public.chat_commands), 0::bigint, 'another account sees none of them');
SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000b1', '{socials}', 'Mine')$$, 'and can use the same name');
RESET ROLE;

DELETE FROM auth.users WHERE id = 'c0330000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.chat_commands WHERE user_id = 'c0330000-0000-4000-8000-0000000000a1'), 0::bigint, 'they go with the account');
SELECT is((SELECT count(*) FROM public.chat_command_names WHERE user_id = 'c0330000-0000-4000-8000-0000000000a1'), 0::bigint, 'and so do the names');

SELECT * FROM finish();
ROLLBACK;
