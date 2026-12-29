BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('95300000-0000-4000-8000-000000000001', 'discord-rules@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id) VALUES ('953000000000000001', '95300000-0000-4000-8000-000000000001', 'Rules', '9530');
INSERT INTO public.discord_built_messages (id, guild_id, name, draft)
  VALUES ('95300000-0000-4000-8000-0000000000aa', '953000000000000001', 'Rules', '{}');
INSERT INTO public.discord_server_settings (guild_id) VALUES ('953000000000000001') ON CONFLICT DO NOTHING;

SELECT is((SELECT join_role_after_rules FROM public.discord_server_settings WHERE guild_id = '953000000000000001'), false,
  'the role goes to everybody who joins until the streamer picks something else');

UPDATE public.discord_server_settings
  SET rules_message_id = '95300000-0000-4000-8000-0000000000aa', join_role_after_rules = true
  WHERE guild_id = '953000000000000001';

SELECT throws_ok($$UPDATE public.discord_server_settings SET rules_button_text = '  ' WHERE guild_id = '953000000000000001'$$,
  '23514', NULL, 'a button without a text is refused');
SELECT throws_ok(format($$UPDATE public.discord_server_settings SET rules_button_text = %L WHERE guild_id = '953000000000000001'$$, repeat('a', 81)),
  '23514', NULL, 'and one that Discord finds too long');

SELECT lives_ok($$DELETE FROM public.discord_built_messages WHERE id = '95300000-0000-4000-8000-0000000000aa'$$, 'the message can be deleted');
SELECT is((SELECT rules_message_id FROM public.discord_server_settings WHERE guild_id = '953000000000000001'), NULL,
  'and then there are no rules to wait for');

SELECT * FROM finish();
ROLLBACK;
