-- Workflows in the analytics schema: the reader gets step types, links and
-- counts, never a name, text or setting; odd definitions don't break the
-- sync; the limits are the ones the plan really gives; and an account that
-- objected is in none of the views.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

-- Accounts: a = free, b = paid, c = objected.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('78200000-0000-4000-8000-0000000000a1', 'sw-wfa-a@test.local', '{"provider":"twitch"}', '{"provider_id":"9782001001","nickname":"sw_wfa_a"}'),
  ('78200000-0000-4000-8000-0000000000b1', 'sw-wfa-b@test.local', '{"provider":"twitch"}', '{"provider_id":"9782001002","nickname":"sw_wfa_b"}'),
  ('78200000-0000-4000-8000-0000000000c1', 'sw-wfa-c@test.local', '{"provider":"twitch"}', '{"provider_id":"9782001003","nickname":"sw_wfa_c"}');
INSERT INTO public.products (id, name) VALUES ('wfa_test', 'Test') ON CONFLICT DO NOTHING;
INSERT INTO public.plans (id, product_id, name) VALUES ('wfa_test_pro', 'wfa_test', 'Pro');
INSERT INTO public.workflow_plan_limits (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
  VALUES ('wfa_test_pro', 'wfa_test_pro', 50, 60, 300, 30);
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('78200000-0000-4000-8000-0000000000b1', 'wfa_test_pro', 'active');

INSERT INTO public.workflows (id, user_id, name) VALUES
  ('78200000-0000-4000-8000-0000000000a2', '78200000-0000-4000-8000-0000000000a1', 'typed-secret'),
  ('78200000-0000-4000-8000-0000000000a3', '78200000-0000-4000-8000-0000000000a1', 'typed-secret odd'),
  ('78200000-0000-4000-8000-0000000000a4', '78200000-0000-4000-8000-0000000000a1', 'typed-secret never saved'),
  ('78200000-0000-4000-8000-0000000000b2', '78200000-0000-4000-8000-0000000000b1', 'B flow'),
  ('78200000-0000-4000-8000-0000000000c2', '78200000-0000-4000-8000-0000000000c1', 'C flow');
INSERT INTO public.workflow_revisions (workflow_id, version, definition) VALUES
  ('78200000-0000-4000-8000-0000000000a2', 1, '{"nodes":[{"id":"trigger","type":"twitch.follow"}],"edges":[]}'),
  ('78200000-0000-4000-8000-0000000000a2', 2, '{
    "nodes": [
      {"id":"trigger","type":"twitch.raid","config":{}},
      {"id":"c","type":"flow.choose_path","label":"typed-secret","config":{}},
      {"id":"m","type":"twitch.send_chat","config":{"message":"typed-secret"}},
      {"id":"d","type":"discord.send_message","config":{"webhookUrl":"https://discord.test/typed-secret"}},
      {"id":"typed-secret","type":"typed-secret text"},
      {"id":"e","type":"flow.end","config":{}}],
    "edges": [
      {"from":"trigger","to":"c","kind":"next"},
      {"from":"c","to":"m","kind":"path:typed-secret"},
      {"from":"c","to":"e","kind":"otherwise"},
      {"from":"m","to":"d","kind":"next"},
      {"from":"m","to":"e","kind":"typed-secret"},
      {"from":"d","to":"typed-secret","kind":"next"},
      {"from":"d","to":"nowhere","kind":"next"}]}'),
  ('78200000-0000-4000-8000-0000000000a3', 1, '{"nodes":"typed-secret","edges":[1,"typed-secret",null]}'),
  ('78200000-0000-4000-8000-0000000000b2', 1, '{"nodes":[{"id":"trigger","type":"twitch.raid"},{"id":"m","type":"twitch.send_chat"}],"edges":[{"from":"trigger","to":"m","kind":"next"}]}'),
  ('78200000-0000-4000-8000-0000000000c2', 1, '{"nodes":[{"id":"trigger","type":"twitch.raid"},{"id":"m","type":"twitch.send_chat"}],"edges":[{"from":"trigger","to":"m","kind":"next"}]}');
UPDATE public.workflows SET current_version = 2 WHERE id = '78200000-0000-4000-8000-0000000000a2';
UPDATE public.workflows SET current_version = 1 WHERE id IN
  ('78200000-0000-4000-8000-0000000000a3', '78200000-0000-4000-8000-0000000000b2', '78200000-0000-4000-8000-0000000000c2');
UPDATE public.workflows SET enabled = true WHERE id = '78200000-0000-4000-8000-0000000000a2';
INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type) VALUES
  ('78200000-0000-4000-8000-0000000000a2', '78200000-0000-4000-8000-0000000000a1', 'twitch', 'stream.raid', 'twitch.raid'),
  ('78200000-0000-4000-8000-0000000000b2', '78200000-0000-4000-8000-0000000000b1', 'twitch', 'stream.raid', 'twitch.raid'),
  ('78200000-0000-4000-8000-0000000000c2', '78200000-0000-4000-8000-0000000000c1', 'twitch', 'stream.raid', 'twitch.raid');
INSERT INTO public.analytics_opt_outs (user_id) VALUES ('78200000-0000-4000-8000-0000000000c1');

-- Everything the views say is read as the reader, so its rights are tested too ---
GRANT analytics_reader TO postgres WITH SET TRUE;
GRANT USAGE ON SCHEMA extensions TO analytics_reader;
SET LOCAL ROLE analytics_reader;
SELECT throws_ok('SELECT 1 FROM public.workflows', '42501', NULL, 'the reader cannot read public.workflows');
SELECT throws_ok('SELECT 1 FROM public.workflow_revisions', '42501', NULL, 'the reader cannot read the definitions');
SELECT throws_ok('SELECT 1 FROM public.workflow_triggers', '42501', NULL, 'the reader cannot read the trigger settings');

SELECT results_eq(
  $$SELECT step_type, kind FROM analytics.workflow_steps WHERE workflow_id = '78200000-0000-4000-8000-0000000000a2' ORDER BY step_no$$,
  $$VALUES ('twitch.raid', 'trigger'), ('flow.choose_path', 'flow'), ('twitch.send_chat', 'action'), ('discord.send_message', 'action'), ('flow.end', 'flow')$$,
  'the steps of the current version, without a type that isn''t one of ours');
SELECT results_eq(
  $$SELECT from_type, to_type, way_out FROM analytics.workflow_links WHERE workflow_id = '78200000-0000-4000-8000-0000000000a2' ORDER BY 1, 2, 3$$,
  $$VALUES ('flow.choose_path', 'flow.end', 'otherwise'), ('flow.choose_path', 'twitch.send_chat', 'path'), ('twitch.raid', 'flow.choose_path', 'next'),
           ('twitch.send_chat', 'discord.send_message', 'next'), ('twitch.send_chat', 'flow.end', NULL)$$,
  'what comes after what; a path only says it is one');
SELECT results_eq(
  $$SELECT enabled, is_off_by_plan, trigger_type, step_count, version FROM analytics.workflows WHERE id = '78200000-0000-4000-8000-0000000000a2'$$,
  $$VALUES (true, false, 'twitch.raid', 3, 2)$$, 'a workflow with its trigger and its steps, without the trigger and End');
SELECT results_eq(
  $$SELECT trigger_type, step_count, version FROM analytics.workflows WHERE id IN ('78200000-0000-4000-8000-0000000000a3', '78200000-0000-4000-8000-0000000000a4') ORDER BY id$$,
  $$VALUES (NULL::text, 0, 1), (NULL, 0, NULL)$$, 'an unreadable definition and a workflow without a version have no steps, and break nothing');
SELECT is_empty(
  $$SELECT 1 FROM analytics.workflow_links WHERE workflow_id = '78200000-0000-4000-8000-0000000000a3'$$, 'unreadable links are left out');

-- Nothing typed gets out --------------------------------------------------------------
SELECT is_empty($$SELECT 1 FROM analytics.workflow_steps v WHERE v::text LIKE '%typed-secret%'$$, 'no typed text in workflow_steps');
SELECT is_empty($$SELECT 1 FROM analytics.workflow_links v WHERE v::text LIKE '%typed-secret%'$$, 'no typed text in workflow_links');
SELECT is_empty($$SELECT 1 FROM analytics.workflows v WHERE v::text LIKE '%typed-secret%'$$, 'no typed text in workflows');

-- Usage next to the plan's limits -------------------------------------------------------
SELECT results_eq(
  $$SELECT workflow_count, enabled_count, max_workflows, largest_step_count, max_steps_per_workflow FROM analytics.workflow_usage WHERE user_id = '78200000-0000-4000-8000-0000000000a1'$$,
  $$VALUES (3, 1, 5, 3, 20)$$, 'a free account next to the free limits');
SELECT results_eq(
  $$SELECT workflow_count, enabled_count, max_workflows, largest_step_count, max_steps_per_workflow FROM analytics.workflow_usage WHERE user_id = '78200000-0000-4000-8000-0000000000b1'$$,
  $$VALUES (1, 0, 50, 1, 60)$$, 'a paid account next to its plan''s limits');

-- An account that objected is in none of them ----------------------------------------------
SELECT is_empty($$SELECT 1 FROM analytics.workflows WHERE user_id = '78200000-0000-4000-8000-0000000000c1'$$, 'not in workflows');
SELECT is_empty($$SELECT 1 FROM analytics.workflow_steps WHERE user_id = '78200000-0000-4000-8000-0000000000c1'$$, 'not in workflow_steps');
SELECT is_empty($$SELECT 1 FROM analytics.workflow_links WHERE user_id = '78200000-0000-4000-8000-0000000000c1'$$, 'not in workflow_links');
SELECT is_empty($$SELECT 1 FROM analytics.workflow_usage WHERE user_id = '78200000-0000-4000-8000-0000000000c1'$$, 'not in workflow_usage');
RESET ROLE;

-- The view writes out the limits rule itself; it has to keep saying what the function says.
SELECT is_empty(
  $$SELECT 1 FROM analytics.workflow_usage u CROSS JOIN LATERAL public.workflow_limits_for_user(u.user_id) l
    WHERE (u.max_workflows, u.max_steps_per_workflow) IS DISTINCT FROM (l.max_workflows, l.max_steps_per_workflow)$$,
  'the same limits as workflow_limits_for_user');
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 day' WHERE user_id = '78200000-0000-4000-8000-0000000000b1';
SELECT results_eq(
  $$SELECT u.max_workflows, l.max_workflows FROM analytics.workflow_usage u CROSS JOIN LATERAL public.workflow_limits_for_user(u.user_id) l
    WHERE u.user_id = '78200000-0000-4000-8000-0000000000b1'$$,
  $$VALUES (5, 5)$$, 'a plan that ran out counts as free in both');

-- Nobody from the API ---------------------------------------------------------------------------
SELECT ok(NOT has_table_privilege('authenticated', 'analytics.workflows', 'SELECT'), 'users have no rights on the views');
SELECT ok(NOT has_table_privilege('anon', 'analytics.workflow_usage', 'SELECT'), 'visitors have no rights on the views');

SELECT * FROM finish();
ROLLBACK;
