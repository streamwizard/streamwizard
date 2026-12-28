-- Ready-made commands that are a workflow (20270303100000): one of each per
-- account, next to the plan's number of workflows, and no way around it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

-- Workflows already in this database would count in the sweep over all users.
UPDATE public.workflows SET enabled = false WHERE enabled;
UPDATE public.workflow_plan_limits SET max_workflows = 1 WHERE id = 'free';
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0360000-0000-4000-8000-0000000000a1', 'ready-made-a@test.local', '{"provider":"email"}', '{}'),
  ('c0360000-0000-4000-8000-0000000000b1', 'ready-made-b@test.local', '{"provider":"email"}', '{}');

CREATE FUNCTION pg_temp.make(p_ready_made text, p_on boolean DEFAULT true) RETURNS uuid LANGUAGE sql AS $$
  SELECT workflow_id FROM public.save_workflow_version(NULL, 'Test', p_on, '{"schemaVersion":1,"nodes":[{"id":"a","type":"command.used"}]}', 1,
    'streamwizard', 'command.used', 'command.used', '{}', p_ready_made => p_ready_made)
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0360000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- Next to the plan's one workflow ------------------------------------------------
SELECT lives_ok($$SELECT pg_temp.make('uptime')$$, 'a ready-made one');
SELECT lives_ok($$SELECT pg_temp.make(NULL)$$, 'leaves room for the one the plan allows');
SELECT lives_ok($$SELECT pg_temp.make('title')$$, 'and can be made when that is there');
SELECT throws_ok($$SELECT pg_temp.make(NULL)$$, '23514', 'workflow limit reached', 'a second one of their own is still too many');
SELECT results_eq('SELECT count(*)::int FROM public.workflows WHERE enabled', ARRAY[3], 'all three are on');

-- No way around the plan ----------------------------------------------------------
SELECT throws_ok($$SELECT pg_temp.make('uptime')$$, '23505', NULL, 'each is there once');
SELECT throws_ok($$SELECT pg_temp.make('hype')$$, '23514', NULL, 'and only the ones we make');
SELECT throws_ok($$UPDATE public.workflows SET ready_made = 'game' WHERE ready_made IS NULL$$, '23514', NULL, 'one of their own can''t become one');
SELECT throws_ok($$UPDATE public.workflows SET ready_made = NULL WHERE ready_made = 'uptime'$$, '23514', NULL, 'and a ready-made one can''t make room for another');
SELECT lives_ok($$DELETE FROM public.workflows WHERE ready_made = 'uptime'$$, 'one can be deleted');
SELECT lives_ok($$SELECT pg_temp.make('uptime')$$, 'and made again');

SET LOCAL "request.jwt.claims" TO '{"sub":"c0360000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$SELECT pg_temp.make('uptime')$$, 'another account has its own');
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
