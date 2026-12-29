-- Saving workflows (20270221100800) and the plan's limit after a downgrade
-- (20270221100900): the last 10 versions stay, a save on an old version is
-- refused, On/Off is only touched when asked, used overlay items are recorded,
-- and extra workflows are switched off, the ones changed last staying on.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(25);

-- Workflows already in this database would count in the sweep over all users.
UPDATE public.workflows SET enabled = false WHERE enabled;

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('61300000-0000-4000-8000-0000000000a1', 'ws-a@test.local', '{"provider":"email"}', '{}'),
  ('61300000-0000-4000-8000-0000000000b1', 'ws-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.products (id, name) VALUES ('ws_test_product', 'Workflow saves test');
INSERT INTO public.plans (id, product_id, name) VALUES ('ws_test_pro', 'ws_test_product', 'Pro');
INSERT INTO public.workflow_plan_limits (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
  VALUES ('ws_test_pro', 'ws_test_pro', 8, 50, 120, 30);

-- What each save sends, short.
CREATE FUNCTION pg_temp.save(p_id uuid, p_on boolean, p_expected integer DEFAULT NULL, p_items text[] DEFAULT '{}')
RETURNS TABLE (workflow_id uuid, version integer, enabled boolean) LANGUAGE sql AS $$
  SELECT workflow_id, version, enabled FROM public.save_workflow_version(p_id, 'Test', p_on, '{"schemaVersion":1}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}',
    p_overlay_items => p_items, p_expected_version => p_expected)
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"61300000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
CREATE TEMP TABLE wf ON COMMIT DROP AS SELECT * FROM pg_temp.save(NULL, NULL);
SELECT results_eq('SELECT version, enabled FROM wf', $$VALUES (1, false)$$, 'a new workflow starts at version 1, switched off');

-- Which version the edits were made on ----------------------------------------
SELECT results_eq($$SELECT version, enabled FROM pg_temp.save((SELECT workflow_id FROM wf), true, 1)$$, $$VALUES (2, true)$$, 'a save on the current version goes through');
SELECT throws_ok($$SELECT * FROM pg_temp.save((SELECT workflow_id FROM wf), NULL, 1)$$, 'WF409', NULL, 'a save on an older version is refused');
SELECT results_eq($$SELECT current_version FROM public.workflows WHERE id = (SELECT workflow_id FROM wf)$$, ARRAY[2], 'a refused save changes nothing');
SELECT results_eq($$SELECT version FROM pg_temp.save((SELECT workflow_id FROM wf), NULL)$$, ARRAY[3], 'a save that names no version goes through');

-- On/Off -----------------------------------------------------------------------
SELECT results_eq($$SELECT enabled FROM public.workflows WHERE id = (SELECT workflow_id FROM wf)$$, ARRAY[true], 'a save without On/Off leaves it on');
UPDATE public.workflows SET enabled = false WHERE id = (SELECT workflow_id FROM wf);
SELECT results_eq($$SELECT enabled FROM pg_temp.save((SELECT workflow_id FROM wf), NULL)$$, ARRAY[false], 'and doesn''t switch it back on');

-- What it uses -------------------------------------------------------------------
SELECT lives_ok($$SELECT * FROM pg_temp.save((SELECT workflow_id FROM wf), NULL, NULL, ARRAY['item-1', 'item-2', 'item-1', ''])$$, 'a save records its overlay items');
SELECT results_eq($$SELECT ref_id FROM public.workflow_resource_refs ORDER BY ref_id$$, ARRAY['item-1', 'item-2'], 'each once');
SELECT lives_ok($$SELECT * FROM pg_temp.save((SELECT workflow_id FROM wf), NULL, NULL, ARRAY['item-2'])$$, 'a later save');
SELECT results_eq($$SELECT ref_id FROM public.workflow_resource_refs$$, ARRAY['item-2'], 'replaces them');
SET LOCAL "request.jwt.claims" TO '{"sub":"61300000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.workflow_resource_refs', 'another user doesn''t see them');
SELECT throws_ok($$SELECT * FROM pg_temp.save((SELECT workflow_id FROM wf), NULL)$$, 'P0002', NULL, 'another user can''t save it');
RESET ROLE;

-- The last 10 versions -------------------------------------------------------------
-- A busy run is still on version 2.
INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event)
  VALUES ('61300000-0000-4000-8000-0000000000f1', (SELECT workflow_id FROM wf), '61300000-0000-4000-8000-0000000000a1', 2, '{}');
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"61300000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
GRANT SELECT ON wf TO service_role;
DO $$ BEGIN FOR i IN 1..9 LOOP PERFORM * FROM pg_temp.save((SELECT workflow_id FROM wf), NULL); END LOOP; END $$;
SELECT results_eq($$SELECT version FROM public.workflow_revisions ORDER BY version$$, $$VALUES (2),(6),(7),(8),(9),(10),(11),(12),(13),(14),(15)$$,
  'the last 10 versions stay, and the one a busy run needs');
SELECT throws_ok('SELECT public.prune_workflow_revisions()', '42501', NULL, 'users can''t run the clean-up');
RESET ROLE;
UPDATE public.workflow_runs SET status = 'succeeded', finished_at = now() WHERE id = '61300000-0000-4000-8000-0000000000f1';
SET LOCAL ROLE service_role;
SELECT is(public.prune_workflow_revisions((SELECT workflow_id FROM wf)), 1, 'the daily clean-up removes it once that run is done');
RESET ROLE;

-- A smaller plan -----------------------------------------------------------------------
INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
  VALUES ('61300000-0000-4000-8000-0000000000b1', 'ws_test_pro', 'active', now() + interval '5 days');
INSERT INTO public.workflows (id, user_id, name)
  SELECT ('61300000-0000-4000-8000-0000000000c' || n)::uuid, '61300000-0000-4000-8000-0000000000b1', 'Flow ' || n FROM generate_series(1, 8) n;
INSERT INTO public.workflow_revisions (workflow_id, version, definition)
  SELECT id, 1, '{"schemaVersion":1}' FROM public.workflows WHERE user_id = '61300000-0000-4000-8000-0000000000b1';
UPDATE public.workflows SET current_version = 1, enabled = true WHERE user_id = '61300000-0000-4000-8000-0000000000b1';
-- Changed in the order of their number: 8 last.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE public.workflows DISABLE TRIGGER workflows_updated_at;
UPDATE public.workflows SET updated_at = now() - make_interval(hours => 10 - right(id::text, 1)::int) WHERE user_id = '61300000-0000-4000-8000-0000000000b1';
ALTER TABLE public.workflows ENABLE TRIGGER workflows_updated_at;

SET LOCAL ROLE service_role;
SELECT is(public.switch_off_workflows_over_limit(), 0, 'nothing happens within the plan''s limit');
RESET ROLE;
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 hour' WHERE user_id = '61300000-0000-4000-8000-0000000000b1';
SET LOCAL ROLE service_role;
SELECT is(public.switch_off_workflows_over_limit(), 0, 'nor right after a paid period ends: the renewal may come in late');
RESET ROLE;
UPDATE public.user_subscriptions SET current_period_end = now() - interval '3 days' WHERE user_id = '61300000-0000-4000-8000-0000000000b1';
SET LOCAL ROLE service_role;
SELECT is(public.switch_off_workflows_over_limit(), 3, 'after that the 3 over the free limit go off');
SELECT is(public.switch_off_workflows_over_limit(), 0, 'once');
RESET ROLE;
SELECT results_eq(
  $$SELECT right(id::text, 1), off_reason FROM public.workflows WHERE user_id = '61300000-0000-4000-8000-0000000000b1' AND NOT enabled ORDER BY id$$,
  $$VALUES ('1', 'plan_limit'), ('2', 'plan_limit'), ('3', 'plan_limit')$$, 'the ones changed longest ago, with the reason');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"61300000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$UPDATE public.workflows SET enabled = true WHERE id = '61300000-0000-4000-8000-0000000000c1'$$, 'WF402', NULL, 'one of them can''t go on while 5 others are');
SELECT lives_ok($$UPDATE public.workflows SET enabled = false WHERE id = '61300000-0000-4000-8000-0000000000c8'$$, 'switching off always works');
SELECT lives_ok($$UPDATE public.workflows SET enabled = true WHERE id = '61300000-0000-4000-8000-0000000000c1'$$, 'and makes room for another');
SELECT results_eq($$SELECT off_reason FROM public.workflows WHERE id = '61300000-0000-4000-8000-0000000000c1'$$, ARRAY[NULL::text], 'which clears its reason');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
