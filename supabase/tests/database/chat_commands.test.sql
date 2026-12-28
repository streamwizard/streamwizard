-- Chat commands (20270301100000, 20270302100000): they stay with their owner, a
-- name is there once per streamer, an account has at most 100, and one starts
-- only a workflow of the same streamer.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(26);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0330000-0000-4000-8000-0000000000a1', 'chat-commands-a@test.local', '{"provider":"email"}', '{}'),
  ('c0330000-0000-4000-8000-0000000000b1', 'chat-commands-b@test.local', '{"provider":"email"}', '{}');

INSERT INTO public.workflows (id, user_id, name) VALUES
  ('c0330000-0000-4000-8000-0000000000a2', 'c0330000-0000-4000-8000-0000000000a1', 'Hype'),
  ('c0330000-0000-4000-8000-0000000000b2', 'c0330000-0000-4000-8000-0000000000b1', 'Theirs');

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

SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, starts_workflow, workflow_id)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{hype}', true, 'c0330000-0000-4000-8000-0000000000a2')$$, 'one that starts a workflow says nothing by itself');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, starts_workflow, workflow_id)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{steal}', true, 'c0330000-0000-4000-8000-0000000000b2')$$, '23503', NULL, 'not a workflow of somebody else');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer, workflow_id)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{both}', 'x', 'c0330000-0000-4000-8000-0000000000a2')$$, '23514', NULL, 'one that only answers has no workflow');
SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, builtin, starts_workflow, workflow_id)
  VALUES ('c0330000-0000-4000-8000-0000000000a1', '{game}', 'game', true, 'c0330000-0000-4000-8000-0000000000a2')$$, '23514', NULL, 'a default command starts none');
SELECT lives_ok($$DELETE FROM public.workflows WHERE id = 'c0330000-0000-4000-8000-0000000000a2'$$, 'a workflow with a command can be deleted');
SELECT results_eq($$SELECT starts_workflow, workflow_id FROM public.chat_commands WHERE names = '{hype}'$$,
  $$VALUES (true, NULL::uuid)$$, 'and the command stays, waiting for another one');
SELECT lives_ok($$DELETE FROM public.chat_commands WHERE names = '{hype}'$$, 'the owner deletes it');

SELECT throws_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  SELECT 'c0330000-0000-4000-8000-0000000000a1', ARRAY['n' || n], 'x' FROM generate_series(1, 98) n$$,
  '23514', NULL, 'at most 100 per account');

SET LOCAL "request.jwt.claims" TO '{"sub":"c0330000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT count(*) FROM public.chat_commands), 0::bigint, 'another account sees none of them');
SELECT lives_ok($$INSERT INTO public.chat_commands (user_id, names, answer)
  VALUES ('c0330000-0000-4000-8000-0000000000b1', '{socials}', 'Mine')$$, 'and can use the same name');
RESET ROLE;

-- An account goes with its commands and workflows at once, whichever is first.
INSERT INTO public.workflows (id, user_id, name) VALUES ('c0330000-0000-4000-8000-0000000000a3', 'c0330000-0000-4000-8000-0000000000a1', 'Last');
SELECT lives_ok($$UPDATE public.chat_commands SET answer = NULL, starts_workflow = true, workflow_id = 'c0330000-0000-4000-8000-0000000000a3' WHERE names = '{socials}'
  AND user_id = 'c0330000-0000-4000-8000-0000000000a1'$$, 'a command can start doing it later');
SELECT lives_ok($$DELETE FROM auth.users WHERE id = 'c0330000-0000-4000-8000-0000000000a1'$$, 'the account can be deleted');
SELECT is((SELECT count(*) FROM public.chat_commands WHERE user_id = 'c0330000-0000-4000-8000-0000000000a1'), 0::bigint, 'they go with the account');
SELECT is((SELECT count(*) FROM public.chat_command_names WHERE user_id = 'c0330000-0000-4000-8000-0000000000a1'), 0::bigint, 'and so do the names');

SELECT * FROM finish();
ROLLBACK;
