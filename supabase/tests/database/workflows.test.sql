-- Workflows (20270221100000, 20270221100100, 20270221100200, 20270221100300, 20270221100400, 20270221100500, 20270221100800): owners edit their own workflows and read their
-- own run history; only the engine (service role) writes runs, steps and
-- waits; admins read for support; revisions are immutable; limits come from
-- the plan; retention follows each owner's plan.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(57);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51700000-0000-4000-8000-0000000000a1', 'wf-a@test.local', '{"provider":"email"}', '{}'),
  ('51700000-0000-4000-8000-0000000000b1', 'wf-b@test.local', '{"provider":"email"}', '{}'),
  ('51700000-0000-4000-8000-0000000000c1', 'wf-admin@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('51700000-0000-4000-8000-0000000000c1', 'admin');

-- A paid plan with its own workflow limits, held by B.
INSERT INTO public.products (id, name) VALUES ('wf_test_product', 'Workflows test');
INSERT INTO public.plans (id, product_id, name) VALUES ('wf_test_pro', 'wf_test_product', 'Pro');
INSERT INTO public.workflow_plan_limits (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
  VALUES ('wf_test_pro', 'wf_test_pro', 50, 50, 120, 30);
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('51700000-0000-4000-8000-0000000000b1', 'wf_test_pro', 'active');

INSERT INTO public.workflow_templates (id, slug, name, definition, is_public) VALUES
  ('51700000-0000-4000-8000-0000000000e1', 'wf-test-public', 'Public', '{}', true),
  ('51700000-0000-4000-8000-0000000000e2', 'wf-test-draft', 'Draft', '{}', false);

-- Owner builds a workflow ------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok(
  $$INSERT INTO public.workflows (id, user_id, name) VALUES ('51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 'Raid thanks')$$,
  'the owner creates a workflow');
SELECT throws_ok(
  $$UPDATE public.workflows SET enabled = true WHERE id = '51700000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a workflow without a saved revision cannot be switched on');
SELECT throws_ok(
  $$INSERT INTO public.workflow_revisions (workflow_id, version, definition) VALUES ('51700000-0000-4000-8000-0000000000a2', 1, '{"schemaVersion":1}')$$,
  '42501', NULL, 'the owner cannot write a revision around the save function');
RESET ROLE;
INSERT INTO public.workflow_revisions (workflow_id, version, definition) VALUES ('51700000-0000-4000-8000-0000000000a2', 1, '{"schemaVersion":1}');
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  $$UPDATE public.workflows SET current_version = 1, enabled = true WHERE id = '51700000-0000-4000-8000-0000000000a2'$$,
  'the owner points the workflow at it and switches it on');
SELECT throws_ok(
  $$UPDATE public.workflow_revisions SET definition = '{}' WHERE workflow_id = '51700000-0000-4000-8000-0000000000a2'$$,
  '42501', NULL, 'the owner cannot change a saved revision');
SELECT lives_ok(
  $$INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type)
    VALUES ('51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 'twitch', 'stream.raid', 'twitch.raid')$$,
  'the owner writes the trigger index row');
SELECT throws_ok(
  $$INSERT INTO public.workflow_resource_refs (workflow_id, kind, ref_id) VALUES ('51700000-0000-4000-8000-0000000000a2', 'overlay_item', 'item-1')$$,
  '42501', NULL, 'the owner cannot write what a workflow uses around the save function');
SELECT throws_ok(
  $$INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event)
    VALUES (gen_random_uuid(), '51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 1, '{}')$$,
  '42501', NULL, 'the owner cannot write run history');
SELECT throws_ok(
  $$UPDATE public.workflows SET user_id = '51700000-0000-4000-8000-0000000000b1' WHERE id = '51700000-0000-4000-8000-0000000000a2'$$,
  '42501', NULL, 'the owner cannot hand a workflow to someone else');
SELECT throws_ok(
  $$SET CONSTRAINTS workflows_current_revision_fkey IMMEDIATE;
    UPDATE public.workflows SET current_version = 9 WHERE id = '51700000-0000-4000-8000-0000000000a2'$$,
  '23503', NULL, 'current_version must name a saved revision');
SET CONSTRAINTS workflows_current_revision_fkey DEFERRED;
RESET ROLE;

-- The engine writes history ------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event) VALUES
    ('51700000-0000-4000-8000-0000000000a3', '51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 1, '{"type":"stream.raid"}');
    INSERT INTO public.workflow_run_steps (run_id, seq, node_id, step_type, outcome, message)
      VALUES ('51700000-0000-4000-8000-0000000000a3', 1, 'chat', 'twitch.send_chat', 'ok', 'Thanked in chat');
    INSERT INTO public.workflow_waits (run_id, user_id, node_id, topic, expires_at)
      VALUES ('51700000-0000-4000-8000-0000000000a3', '51700000-0000-4000-8000-0000000000a1', 'wait', 'stream.follow', now() + interval '5 minutes')$$,
  'the service role writes runs, steps and waits');
SELECT throws_ok(
  $$INSERT INTO public.workflow_run_steps (run_id, seq, node_id, step_type, outcome)
    VALUES ('51700000-0000-4000-8000-0000000000a3', 1, 'chat', 'twitch.send_chat', 'failed')$$,
  '23505', NULL, 'a step is logged once per (run, seq)');
SELECT throws_ok(
  $$UPDATE public.workflow_runs SET status = 'succeeded' WHERE id = '51700000-0000-4000-8000-0000000000a3'$$,
  '23514', NULL, 'a finished run needs finished_at');
SELECT throws_ok(
  $$UPDATE public.workflow_revisions SET definition = '{}' WHERE workflow_id = '51700000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'revisions stay immutable even for the service role');
RESET ROLE;

-- Owner reads history --------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq('SELECT id FROM public.workflow_runs', ARRAY['51700000-0000-4000-8000-0000000000a3'::uuid], 'the owner reads their runs');
SELECT results_eq('SELECT message FROM public.workflow_run_steps', ARRAY['Thanked in chat'], 'the owner reads their step log');
SELECT throws_ok('SELECT 1 FROM public.workflow_waits', '42501', NULL, 'waits are engine-only');
SELECT throws_ok(
  $$UPDATE public.workflow_runs SET error = 'x'$$, '42501', NULL, 'the owner cannot change a run');
SELECT results_eq('SELECT name FROM public.workflow_templates', ARRAY['Public'], 'users see public templates only');
SELECT throws_ok(
  $$INSERT INTO public.workflow_templates (slug, name, definition) VALUES ('wf-test-mine', 'Mine', '{}')$$,
  '42501', NULL, 'users cannot add templates');
SELECT results_eq($$SELECT max_workflows FROM public.workflow_plan_limits WHERE id = 'free'$$, ARRAY[5], 'users read the plan limits');
UPDATE public.workflow_plan_limits SET max_workflows = 999 WHERE id = 'free';
SELECT throws_ok(
  $$SELECT public.workflow_limits_for_user('51700000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'users cannot call the limits lookup');
RESET ROLE;
SELECT results_eq($$SELECT max_workflows FROM public.workflow_plan_limits WHERE id = 'free'$$, ARRAY[5], 'a user''s update of the limits changes nothing');

-- Another user ---------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.workflows', 'another user sees no workflows');
SELECT is_empty('SELECT 1 FROM public.workflow_revisions', 'another user sees no revisions');
SELECT is_empty('SELECT 1 FROM public.workflow_triggers', 'another user sees no triggers');
SELECT is_empty('SELECT 1 FROM public.workflow_runs', 'another user sees no runs');
SELECT is_empty('SELECT 1 FROM public.workflow_run_steps', 'another user sees no steps');
SELECT throws_ok(
  $$INSERT INTO public.workflow_revisions (workflow_id, version, definition) VALUES ('51700000-0000-4000-8000-0000000000a2', 2, '{}')$$,
  '42501', NULL, 'another user cannot add a revision to the owner''s workflow');
SELECT throws_ok(
  $$INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type)
    VALUES ('51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000b1', 'twitch', 'stream.follow', 'twitch.follow')$$,
  '42501', NULL, 'another user cannot hang a trigger on the owner''s workflow');
UPDATE public.workflows SET enabled = false WHERE id = '51700000-0000-4000-8000-0000000000a2';
RESET ROLE;
SELECT results_eq($$SELECT enabled FROM public.workflows WHERE id = '51700000-0000-4000-8000-0000000000a2'$$, ARRAY[true],
  'another user cannot switch the owner''s workflow off');

-- Visitors -----------------------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.workflows', '42501', NULL, 'anon cannot read workflows');
SELECT throws_ok('SELECT 1 FROM public.workflow_runs', '42501', NULL, 'anon cannot read runs');
RESET ROLE;

-- Admins -------------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
-- A strong session's authenticator code is recent.
SELECT set_config('request.jwt.claims', format('{"sub":"51700000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":%s}]}',
  extract(epoch FROM now())::bigint), true);
SELECT isnt_empty('SELECT 1 FROM public.workflow_runs', 'a strong admin reads runs for support');
SELECT isnt_empty('SELECT 1 FROM public.workflow_run_steps', 'a strong admin reads the step log');
SELECT is_empty('SELECT 1 FROM public.workflow_revisions', 'an admin cannot read definitions: they can hold a Discord webhook link');
SELECT results_eq('SELECT count(*)::int FROM public.workflow_templates', ARRAY[2], 'a strong admin sees draft templates');
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.workflow_runs', 'an admin without a strong session reads nothing');
RESET ROLE;

-- Limits, retention and orphans ----------------------------------------------------------------
INSERT INTO public.workflows (id, user_id, name) VALUES ('51700000-0000-4000-8000-0000000000b2', '51700000-0000-4000-8000-0000000000b1', 'B flow');
INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event, status, started_at, finished_at) VALUES
  ('51700000-0000-4000-8000-00000000a0a1', '51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 1, '{}', 'succeeded', now() - interval '9 days', now() - interval '9 days'),
  ('51700000-0000-4000-8000-00000000a0a2', '51700000-0000-4000-8000-0000000000a2', '51700000-0000-4000-8000-0000000000a1', 1, '{}', 'failed', now() - interval '3 days', now() - interval '3 days'),
  ('51700000-0000-4000-8000-00000000b0b1', '51700000-0000-4000-8000-0000000000b2', '51700000-0000-4000-8000-0000000000b1', 1, '{}', 'succeeded', now() - interval '20 days', now() - interval '20 days'),
  ('51700000-0000-4000-8000-00000000b0b2', '51700000-0000-4000-8000-0000000000b2', '51700000-0000-4000-8000-0000000000b1', 1, '{}', 'running', now() - interval '30 hours', NULL);
INSERT INTO public.workflow_run_steps (run_id, seq, node_id, step_type, outcome)
  VALUES ('51700000-0000-4000-8000-00000000a0a1', 1, 'n', 'flow.noop', 'ok');

SET LOCAL ROLE service_role;
SELECT results_eq(
  $$SELECT id, max_workflows, history_retention_days FROM public.workflow_limits_for_user('51700000-0000-4000-8000-0000000000a1')$$,
  $$VALUES ('free', 5, 7)$$, 'a user without a plan gets the free limits');
SELECT results_eq(
  $$SELECT id, max_workflows, history_retention_days FROM public.workflow_limits_for_user('51700000-0000-4000-8000-0000000000b1')$$,
  $$VALUES ('wf_test_pro', 50, 30)$$, 'an active plan''s limits win over free');
SELECT is(public.purge_expired_workflow_runs(), 1, 'retention deletes the one run past its owner''s plan retention');
SELECT results_eq(
  $$SELECT id FROM public.workflow_runs WHERE id::text LIKE '51700000-0000-4000-8000-0000000%0%' AND id::text NOT LIKE '%a3' ORDER BY id$$,
  $$VALUES ('51700000-0000-4000-8000-00000000a0a2'::uuid), ('51700000-0000-4000-8000-00000000b0b1'::uuid), ('51700000-0000-4000-8000-00000000b0b2'::uuid)$$,
  'free runs under 7 days, paid runs under 30 days and running runs stay');
SELECT is(public.fail_orphaned_workflow_runs(), 1, 'a run stuck in running for over a day is marked failed');
RESET ROLE;
SELECT is_empty(
  $$SELECT 1 FROM public.workflow_run_steps WHERE run_id = '51700000-0000-4000-8000-00000000a0a1'$$,
  'a purged run takes its step log with it');

-- Orphans are judged by their last activity, not their start (20270221100500) ------------------
INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event, started_at)
  SELECT ('51700000-0000-4000-8000-00000000c0c' || n)::uuid, '51700000-0000-4000-8000-0000000000b2', '51700000-0000-4000-8000-0000000000b1', 1, '{}', now() - interval '60 hours'
  FROM generate_series(1, 5) n;
INSERT INTO public.workflow_run_steps (run_id, seq, node_id, step_type, outcome, at) VALUES
  ('51700000-0000-4000-8000-00000000c0c1', 1, 'first', 'flow.wait', 'ok', now() - interval '34 hours'),
  ('51700000-0000-4000-8000-00000000c0c1', 2, 'second', 'flow.wait', 'ok', now() - interval '10 hours'),
  ('51700000-0000-4000-8000-00000000c0c2', 1, 'wait', 'flow.wait_for', 'ok', now() - interval '27 hours'),
  ('51700000-0000-4000-8000-00000000c0c3', 1, 'chat', 'twitch.send_chat', 'ok', now() - interval '27 hours'),
  ('51700000-0000-4000-8000-00000000c0c4', 1, 'wait', 'flow.wait_for', 'ok', now() - interval '27 hours'),
  ('51700000-0000-4000-8000-00000000c0c5', 1, 'wait', 'flow.wait_for', 'ok', now() - interval '27 hours');
INSERT INTO public.workflow_waits (run_id, user_id, node_id, topic, expires_at, consumed_at) VALUES
  ('51700000-0000-4000-8000-00000000c0c2', '51700000-0000-4000-8000-0000000000b1', 'wait', 'stream.follow', now() + interval '1 hour', NULL),
  ('51700000-0000-4000-8000-00000000c0c4', '51700000-0000-4000-8000-0000000000b1', 'wait', 'stream.follow', now() - interval '3 hours', NULL),
  ('51700000-0000-4000-8000-00000000c0c5', '51700000-0000-4000-8000-0000000000b1', 'wait', 'stream.follow', now() + interval '1 hour', now() - interval '27 hours');
SET LOCAL ROLE service_role;
SELECT is(public.fail_orphaned_workflow_runs(), 3, 'only runs with no recent step and no open wait are marked failed');
RESET ROLE;
SELECT results_eq(
  $$SELECT right(id::text, 4), status FROM public.workflow_runs WHERE id::text LIKE '51700000-%c0c_' ORDER BY id$$,
  $$VALUES ('c0c1', 'running'), ('c0c2', 'running'), ('c0c3', 'failed'), ('c0c4', 'failed'), ('c0c5', 'failed')$$,
  'a recent step or an open wait keeps a long run going; an expired or claimed wait does not');
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT public.fail_orphaned_workflow_runs()', '42501', NULL, 'users cannot run the sweep');
RESET ROLE;

-- Saving a version is one transaction (20270221100200) ----------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
CREATE TEMP TABLE saved ON COMMIT DROP AS
  SELECT * FROM public.save_workflow_version(NULL, 'Saved', false, '{"schemaVersion":1}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}');
SELECT results_eq(
  $$SELECT s.version, w.current_version, t.event_type FROM saved s JOIN public.workflows w ON w.id = s.workflow_id JOIN public.workflow_triggers t ON t.workflow_id = s.workflow_id$$,
  $$VALUES (1, 1, 'stream.raid')$$, 'a first save creates the workflow, version 1 and its trigger row together');
SELECT results_eq(
  $$SELECT version FROM public.save_workflow_version((SELECT workflow_id FROM saved), 'Saved', true, '{"schemaVersion":1}', 1, 'twitch', 'stream.follow', 'twitch.follow', '{}')$$,
  $$VALUES (2)$$, 'the next save is version 2');
SELECT results_eq(
  $$SELECT w.current_version, w.enabled, t.event_type FROM public.workflows w JOIN public.workflow_triggers t ON t.workflow_id = w.id WHERE w.id = (SELECT workflow_id FROM saved)$$,
  $$VALUES (2, true, 'stream.follow')$$, 'the version pointer and the trigger row move together');
SELECT * FROM public.save_workflow_version((SELECT workflow_id FROM saved), 'Saved', true, '{"schemaVersion":1}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}', NULL, ARRAY['stream.follow']);
SELECT results_eq(
  $$SELECT t.listens_to FROM public.workflow_triggers t WHERE t.workflow_id = (SELECT workflow_id FROM saved)$$,
  $$VALUES (ARRAY['stream.follow'])$$, 'a save keeps the event types its steps wait for');
SELECT lives_ok(
  $$SELECT * FROM public.save_workflow_version(NULL, 'Friday stream', false, '{"schemaVersion":1}', 1, 'streamwizard', 'schedule.time', 'flow.schedule', '{}')$$,
  'a schedule trigger is indexed with provider streamwizard');
SET LOCAL "request.jwt.claims" TO '{"sub":"51700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok(
  $$SELECT * FROM public.save_workflow_version((SELECT workflow_id FROM saved), 'Mine now', true, '{"schemaVersion":1}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}')$$,
  'P0002', 'workflow not found', 'nobody saves a version of someone else''s workflow');
-- In its own statement: a query can't see rows the function it calls inserts.
CREATE TEMP TABLE sneaky ON COMMIT DROP AS
  SELECT * FROM public.save_workflow_version(NULL, 'Sneaky', false, '{"schemaVersion":1}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}', '51700000-0000-4000-8000-0000000000b1');
SELECT results_eq(
  $$SELECT w.user_id FROM sneaky s JOIN public.workflows w ON w.id = s.workflow_id$$,
  $$VALUES ('51700000-0000-4000-8000-0000000000a1'::uuid)$$, 'a signed-in caller always saves as themselves, whatever p_user_id says');
RESET ROLE;

-- The plan's workflow count is enforced by the database (20270221100100) ----------------------
SELECT lives_ok(
  $$INSERT INTO public.workflows (user_id, name) SELECT '51700000-0000-4000-8000-0000000000a1', 'Filler ' || n FROM generate_series(1, 3) n$$,
  'a free user fills up to 5 workflows');
SELECT throws_ok(
  $$INSERT INTO public.workflows (user_id, name) VALUES ('51700000-0000-4000-8000-0000000000a1', 'One too many')$$,
  '23514', 'workflow limit reached', 'a sixth workflow on the free plan is refused, however it is written');

-- Deleting the account deletes everything ------------------------------------------------------
DELETE FROM auth.users WHERE id = '51700000-0000-4000-8000-0000000000a1';
SELECT is_empty(
  $$SELECT 1 FROM public.workflows WHERE user_id = '51700000-0000-4000-8000-0000000000a1'
    UNION ALL SELECT 1 FROM public.workflow_runs WHERE user_id = '51700000-0000-4000-8000-0000000000a1'
    UNION ALL SELECT 1 FROM public.workflow_triggers WHERE user_id = '51700000-0000-4000-8000-0000000000a1'$$,
  'deleting the account deletes its workflows, triggers and history');

SELECT * FROM finish();
ROLLBACK;
