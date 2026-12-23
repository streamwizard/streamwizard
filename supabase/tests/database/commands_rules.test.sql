-- Chat command tables (20270219100000): signed-in users have no access to
-- custom_commands, manage only the default commands of their own channel, and
-- every commands row points at exactly one command.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

-- Two Twitch signups; the signup triggers give each channel one disabled row
-- per default command.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('71900000-0000-4000-8000-0000000000a1', 'cmd-rules-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9719000001","nickname":"cmd_rules_a"}'),
  ('71900000-0000-4000-8000-0000000000b1', 'cmd-rules-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9719000002","nickname":"cmd_rules_b"}');

INSERT INTO public.default_chat_commands (id, command, message, action) VALUES
  ('71900000-0000-4000-8000-00000000d001', '!cmdrules', 'hello', 'none');
INSERT INTO public.custom_commands (id, command, message) VALUES
  ('71900000-0000-4000-8000-00000000c001', '!cmdrulescustom', 'custom hello');
-- The server links a custom command to channel B.
INSERT INTO public.commands (id, channel_id, custom_command_id) VALUES
  ('71900000-0000-4000-8000-00000000e001', '9719000002', '71900000-0000-4000-8000-00000000c001');

-- Grants -----------------------------------------------------------------------
SELECT ok(NOT has_table_privilege('authenticated', 'public.custom_commands', 'SELECT, INSERT, UPDATE, DELETE')
  AND NOT has_any_column_privilege('authenticated', 'public.custom_commands', 'SELECT, INSERT, UPDATE'),
  'authenticated holds no privilege on custom_commands');
SELECT ok(NOT has_table_privilege('anon', 'public.custom_commands', 'SELECT, INSERT, UPDATE, DELETE')
  AND NOT has_table_privilege('anon', 'public.commands', 'SELECT, INSERT, UPDATE, DELETE'),
  'anon holds no privilege on the command tables');
SELECT is_empty($$SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'custom_commands'$$,
  'custom_commands has no policies: service role only');
SELECT ok(has_table_privilege('service_role', 'public.custom_commands', 'SELECT'),
  'the service role still reads custom_commands');
SELECT ok(NOT has_column_privilege('authenticated', 'public.commands', 'custom_command_id', 'INSERT')
  AND NOT has_column_privilege('authenticated', 'public.commands', 'custom_command_id', 'UPDATE'),
  'authenticated may not write the custom command link');
SELECT ok(NOT has_column_privilege('authenticated', 'public.commands', 'channel_id', 'UPDATE')
  AND NOT has_column_privilege('authenticated', 'public.commands', 'default_command_id', 'UPDATE'),
  'authenticated may not move a commands row to another channel or command');

-- One target per row, for every role ----------------------------------------------
SELECT throws_ok($$INSERT INTO public.commands (channel_id) VALUES ('9719000001')$$,
  '23514', NULL, 'a commands row with no command is refused');
SELECT throws_ok($$INSERT INTO public.commands (channel_id, default_command_id, custom_command_id)
    VALUES ('9719000001', '71900000-0000-4000-8000-00000000d001', '71900000-0000-4000-8000-00000000c001')$$,
  '23514', NULL, 'a commands row with two commands is refused');
SELECT throws_ok($$UPDATE public.commands SET custom_command_id = NULL WHERE id = '71900000-0000-4000-8000-00000000e001'$$,
  '23514', NULL, 'a commands row cannot lose its only command');

-- The owner of channel A -----------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT throws_ok('SELECT id FROM public.custom_commands', '42501', NULL,
  'a signed-in user cannot read custom_commands');
SELECT is_empty($$SELECT 1 FROM public.commands WHERE channel_id <> '9719000001'$$,
  'a user reads only their own channel''s commands');
SELECT lives_ok($$INSERT INTO public.commands (channel_id, default_command_id, enabled)
    VALUES ('9719000001', '71900000-0000-4000-8000-00000000d001', true)$$,
  'the owner can turn a default command on for their channel');
SELECT results_eq(
  $$WITH u AS (UPDATE public.commands SET enabled = false
      WHERE channel_id = '9719000001' AND default_command_id = '71900000-0000-4000-8000-00000000d001' RETURNING enabled)
    SELECT enabled FROM u$$,
  ARRAY[false], 'the owner can turn it off again');
SELECT throws_ok($$INSERT INTO public.commands (channel_id, custom_command_id)
    VALUES ('9719000001', '71900000-0000-4000-8000-00000000c001')$$,
  '42501', NULL, 'a user cannot link a custom command');
SELECT throws_ok($$UPDATE public.commands SET custom_command_id = '71900000-0000-4000-8000-00000000c001'
    WHERE channel_id = '9719000001'$$,
  '42501', NULL, 'a user cannot point a row at a custom command');
SELECT throws_ok($$UPDATE public.commands SET channel_id = '9719000002' WHERE channel_id = '9719000001'$$,
  '42501', NULL, 'a user cannot move a row to another channel');
SELECT throws_ok($$INSERT INTO public.commands (channel_id, default_command_id, enabled)
    VALUES ('9719000002', '71900000-0000-4000-8000-00000000d001', true)$$,
  '42501', NULL, 'a user cannot add a command to another channel');
SELECT is_empty(
  $$WITH u AS (UPDATE public.commands SET enabled = false WHERE channel_id = '9719000002' RETURNING 1) SELECT * FROM u$$,
  'a user cannot change another channel''s commands');
SELECT lives_ok($$DELETE FROM public.commands
    WHERE channel_id = '9719000001' AND default_command_id = '71900000-0000-4000-8000-00000000d001'$$,
  'the owner can remove their own row');
RESET ROLE;

-- anon ---------------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT id FROM public.commands', '42501', NULL, 'anon cannot read commands');
RESET ROLE;

-- The service role (the bot) -----------------------------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq(
  $$SELECT cc.command FROM public.commands c JOIN public.custom_commands cc ON cc.id = c.custom_command_id
    WHERE c.channel_id = '9719000002'$$,
  ARRAY['!cmdrulescustom'], 'the service role reads a channel''s custom commands');
SELECT lives_ok($$UPDATE public.commands SET enabled = false WHERE id = '71900000-0000-4000-8000-00000000e001'$$,
  'the service role still writes every commands column');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
