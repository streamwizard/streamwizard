-- Ready-made commands that are a workflow (20270303100000, 20270304100000): one
-- of each per account, next to the plan's number of workflows, and no way around it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(32);

-- Workflows already in this database would count in the sweep over all users.
UPDATE public.workflows SET enabled = false WHERE enabled;
UPDATE public.workflow_plan_limits SET max_workflows = 1 WHERE id = 'free';
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0360000-0000-4000-8000-0000000000a1', 'ready-made-a@test.local', '{"provider":"email"}', '{}'),
  ('c0360000-0000-4000-8000-0000000000b1', 'ready-made-b@test.local', '{"provider":"email"}', '{}');

CREATE FUNCTION pg_temp.definition(p_steps text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('schemaVersion', 1, 'nodes', jsonb_agg(jsonb_build_object('id', n::text, 'type', step)))
  FROM unnest(p_steps) WITH ORDINALITY AS s(step, n)
$$;
-- Our server makes a ready-made one for somebody; one of their own they make themselves.
CREATE FUNCTION pg_temp.make(p_ready_made text, p_user uuid DEFAULT 'c0360000-0000-4000-8000-0000000000a1') RETURNS uuid LANGUAGE sql AS $$
  SELECT workflow_id FROM public.save_workflow_version(NULL, 'Test', true, pg_temp.definition('{command.used,twitch.stream_now,twitch.send_chat}'), 1,
    'streamwizard', 'command.used', 'command.used', '{}', p_user, p_ready_made => p_ready_made)
$$;
CREATE FUNCTION pg_temp.change(p_ready_made text, p_steps text[], p_trigger text DEFAULT 'command.used') RETURNS boolean LANGUAGE sql AS $$
  SELECT became_own FROM public.save_workflow_version((SELECT id FROM public.workflows WHERE ready_made = p_ready_made), 'Test', NULL,
    pg_temp.definition(p_steps), 1, 'streamwizard', p_trigger, p_trigger, '{}')
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok($$SELECT pg_temp.make('uptime')$$, 'a ready-made one');
SELECT lives_ok($$SELECT pg_temp.make(NULL)$$, 'leaves room for the one the plan allows');
SELECT lives_ok($$SELECT pg_temp.make('title')$$, 'and can be made when that is there');
SELECT throws_ok($$SELECT pg_temp.make(NULL)$$, '23514', 'workflow limit reached', 'a second one of their own is still too many');
SELECT throws_ok($$SELECT pg_temp.make('uptime')$$, '23505', NULL, 'each is there once');
SELECT throws_ok($$SELECT pg_temp.make('hype')$$, '23514', NULL, 'and only the ones we make');
SELECT lives_ok($$SELECT pg_temp.make('uptime', 'c0360000-0000-4000-8000-0000000000b1')$$, 'another account has its own');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0360000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq('SELECT count(*)::int FROM public.workflows WHERE enabled', ARRAY[3], 'all three are on');

-- No way around the plan ----------------------------------------------------------
SELECT throws_ok($$SELECT pg_temp.make('game')$$, '42501', NULL, 'a streamer can''t make one with steps of their own');
SELECT throws_ok($$INSERT INTO public.workflows (user_id, name, ready_made, ready_made_steps) VALUES ('c0360000-0000-4000-8000-0000000000a1', 'Mine', 'game', '{twitch.raid}')$$,
  '42501', NULL, 'nor past the function');
SELECT throws_ok($$UPDATE public.workflows SET ready_made = 'game', ready_made_steps = '{}' WHERE ready_made IS NULL$$, '23514', NULL, 'one of their own can''t become one');
SELECT throws_ok($$UPDATE public.workflows SET ready_made_steps = '{command.used,overlay.show_message}' WHERE ready_made = 'uptime'$$, '23514', NULL, 'nor can one get room for more steps');
SELECT throws_ok($$UPDATE public.workflow_triggers t SET event_type = 'channel.raid', trigger_type = 'twitch.raid'
  FROM public.workflows w WHERE w.id = t.workflow_id AND w.ready_made = 'uptime'$$, '23514', NULL, 'nor something else that starts it');

-- Changing one ----------------------------------------------------------------------
SELECT is(pg_temp.change('uptime', '{command.used,twitch.send_chat}'), false, 'without a step it stays ready-made');
SELECT is(pg_temp.change('uptime', '{command.used,twitch.send_chat,twitch.stream_now,flow.end}'), false, 'and so it does with that step back, somewhere else');
SELECT throws_ok($$SELECT pg_temp.change('uptime', '{command.used,twitch.stream_now,twitch.send_chat,twitch.send_chat}')$$, '23514', 'workflow limit reached', 'one more of the same step has no room');
SELECT throws_ok($$SELECT pg_temp.change('uptime', '{command.used,overlay.show_message}')$$, '23514', 'workflow limit reached', 'nor has another step');
SELECT throws_ok($$SELECT pg_temp.change('uptime', '{twitch.raid,twitch.send_chat}', 'twitch.raid')$$, '23514', 'workflow limit reached', 'nor another start');
SELECT throws_ok($$UPDATE public.workflows SET ready_made = NULL, ready_made_steps = NULL WHERE ready_made = 'uptime'$$, '23514', 'workflow limit reached', 'nor calling it their own');
SELECT is((SELECT current_version FROM public.workflows WHERE ready_made = 'uptime'), 3, 'and what was saved is still there');

SELECT lives_ok($$DELETE FROM public.workflows WHERE ready_made IS NULL$$, 'with their own one deleted');
SELECT is(pg_temp.change('uptime', '{twitch.raid,twitch.send_chat}', 'twitch.raid'), true, 'there is room, and it becomes theirs');
SELECT results_eq($$SELECT enabled FROM public.workflows WHERE ready_made IS NULL$$, ARRAY[true], 'it stays on');
SELECT throws_ok($$SELECT pg_temp.make(NULL)$$, '23514', 'workflow limit reached', 'and counts');

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok($$SELECT pg_temp.make('uptime')$$, 'the ready-made one can be made again');
SELECT is((SELECT count(*)::int FROM public.workflows WHERE user_id = 'c0360000-0000-4000-8000-0000000000a1'), 3, 'next to it');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0360000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is(pg_temp.change('uptime', '{command.used,overlay.show_message}'), true, 'another account has room of its own');
SELECT lives_ok($$DELETE FROM public.workflows$$, 'and can delete it');
SELECT results_eq('SELECT count(*)::int FROM public.workflows', ARRAY[0], 'nothing is left there');
RESET ROLE;

-- After a downgrade -----------------------------------------------------------------
UPDATE public.workflow_plan_limits SET max_workflows = 0 WHERE id = 'free';
SET LOCAL ROLE service_role;
SELECT is(public.switch_off_workflows_over_limit(), 1, 'only the one of their own goes off');
RESET ROLE;
SELECT is_empty('SELECT 1 FROM public.workflows WHERE enabled AND ready_made IS NULL', 'that one');

SELECT results_eq(
  $$SELECT workflow_count, enabled_count FROM analytics.workflow_usage WHERE user_id = 'c0360000-0000-4000-8000-0000000000a1'$$,
  $$VALUES (1, 0)$$, 'and what we measure next to the limit leaves them out too');

SELECT * FROM finish();
ROLLBACK;
