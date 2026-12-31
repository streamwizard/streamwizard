-- Slash commands of workflows that are on (20270228104800): one of each name in
-- a server, and no more than the plan allows, for a switch and for a save.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e000000-0000-4000-8000-0000000000a1', 'command-cap-a@test.local', '{"provider":"email"}', '{}'),
  ('5e000000-0000-4000-8000-0000000000b1', 'command-cap-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.products (id, name) VALUES ('command_cap_test', 'Command cap test');
INSERT INTO public.plans (id, product_id, name) VALUES ('command_cap_test', 'command_cap_test', 'Two commands');
INSERT INTO public.workflow_plan_limits (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
  VALUES ('command_cap_test', 'command_cap_test', 20, 50, 120, 30);
INSERT INTO public.discord_plan_limits (id, plan_id, max_servers, max_alert_targets, max_clip_rules, max_reward_roles,
    max_ticket_panels, max_voice_hubs, max_messages, max_message_schedules, max_stat_channels, max_commands, max_invite_extras)
  VALUES ('command_cap_test', 'command_cap_test', 3, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0);
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5e000000-0000-4000-8000-0000000000a1', 'command_cap_test', 'active'),
  ('5e000000-0000-4000-8000-0000000000b1', 'command_cap_test', 'active');

-- Saves the workflow with this name, new or again, as its owner. No command: it starts with a raid.
CREATE FUNCTION pg_temp.save(p_name text, p_on boolean, p_command text DEFAULT NULL, p_server text DEFAULT '')
RETURNS boolean LANGUAGE sql AS $$
  SELECT s.enabled FROM public.save_workflow_version(
    (SELECT w.id FROM public.workflows w WHERE w.name = p_name AND w.user_id = auth.uid()), p_name, p_on, '{"schemaVersion":1}', 1,
    CASE WHEN p_command IS NULL THEN 'twitch' ELSE 'discord' END,
    CASE WHEN p_command IS NULL THEN 'stream.raid' ELSE 'discord.command_used' END,
    CASE WHEN p_command IS NULL THEN 'twitch.raid' ELSE 'discord.command_used' END,
    CASE WHEN p_command IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('commandName', p_command, 'serverId', p_server) END) s
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5e000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- One of each name in a server ------------------------------------------------
SELECT is(pg_temp.save('one', true, 'vote', '900000000000000001'), true, 'a command goes on');
SELECT is(pg_temp.save('two', false, 'vote', '900000000000000001'), false, 'the same name can be saved while it is off');
SELECT throws_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'two'$$, 'WF412', NULL, 'and is refused when it is switched on');
SELECT throws_ok($$SELECT pg_temp.save('two', true, 'vote', '')$$, 'WF412', NULL, 'also for all servers, which has that server in it');
SELECT is(pg_temp.save('two', true, 'vote', '900000000000000002'), true, 'in another server the name is free');
SELECT is(pg_temp.save('one', NULL, 'vote', '900000000000000001'), true, 'a workflow is never in its own way');
SELECT throws_ok($$SELECT pg_temp.save('one', NULL, 'vote', '900000000000000002')$$, 'WF412', NULL,
  'one that stays on can''t take over a name either');
SELECT is((SELECT t.config ->> 'serverId' FROM public.workflow_triggers t JOIN public.workflows w ON w.id = t.workflow_id WHERE w.name = 'one'),
  '900000000000000001', 'and a refused save changes nothing');

-- No more than the plan allows ------------------------------------------------
SELECT is(pg_temp.save('three', false, 'clip'), false, 'a third command can be saved while it is off');
SELECT throws_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'three'$$, 'WF412', NULL, 'and is refused when two are on');
SELECT is(pg_temp.save('raid', true), true, 'a workflow without a command doesn''t count');
SELECT throws_ok($$SELECT pg_temp.save('raid', NULL, 'clip')$$, 'WF412', NULL, 'until it starts with one');
SELECT is(pg_temp.save('two', false, 'vote', '900000000000000001'), false, 'one that clashes can still be switched off');
SELECT lives_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'three'$$, 'which makes room');

-- Somebody else ---------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"5e000000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is(pg_temp.save('theirs', true, 'vote', '900000000000000001'), true, 'another account has names and a count of its own');
RESET ROLE;

SELECT is(has_function_privilege('authenticated', 'public.enforce_workflow_command_cap()', 'EXECUTE'), false, 'nobody signed in can call it');
SELECT is(has_function_privilege('anon', 'public.enforce_workflow_command_cap()', 'EXECUTE'), false, 'and nobody signed out');

SELECT * FROM finish();
ROLLBACK;
