-- purge_expired_workflow_runs looks up the plan limits once per owner, not once
-- per stored run (20270314142700). Which runs go is in workflows.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(3);

-- One owner with 300 finished runs, of which one is past the free plan's 7 days.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES ('51720000-0000-4000-8000-0000000000a1', 'retention-a@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.workflows (id, user_id, name)
  VALUES ('51720000-0000-4000-8000-0000000000a2', '51720000-0000-4000-8000-0000000000a1', 'A flow');
INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event, status, started_at, finished_at)
  SELECT gen_random_uuid(), '51720000-0000-4000-8000-0000000000a2', '51720000-0000-4000-8000-0000000000a1', 1, '{}', 'succeeded', t, t
  FROM generate_series(1, 300) n, LATERAL (SELECT now() - CASE WHEN n = 1 THEN interval '8 days' ELSE interval '6 days' END AS t) times;

-- How often this transaction has looked in the plan limits so far.
CREATE FUNCTION pg_temp.limits_read() RETURNS bigint LANGUAGE sql VOLATILE AS $$
  SELECT seq_scan + coalesce(idx_scan, 0) FROM pg_stat_xact_user_tables WHERE relid = 'public.workflow_plan_limits'::regclass;
$$;
CREATE TEMP TABLE before_purge AS SELECT pg_temp.limits_read() AS lookups;

SELECT is(public.purge_expired_workflow_runs(), 1, 'the run past the retention goes');
SELECT is(
  (SELECT count(*)::integer FROM public.workflow_runs WHERE user_id = '51720000-0000-4000-8000-0000000000a1'),
  299, 'the others stay');
SELECT cmp_ok(
  pg_temp.limits_read() - (SELECT lookups FROM before_purge), '<=',
  (SELECT count(DISTINCT user_id) FROM public.workflows), 'the limits are looked up once per owner');

SELECT * FROM finish();
ROLLBACK;
