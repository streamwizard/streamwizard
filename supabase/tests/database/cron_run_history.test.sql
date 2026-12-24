-- The history of the cron jobs (20270226230200): a finished run goes after 14
-- days, one that is still going stays. As postgres, the role the jobs run as.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

SELECT results_eq($$SELECT schedule, username FROM cron.job WHERE jobname = 'purge-cron-run-history'$$,
  $$VALUES ('53 4 * * *', 'postgres')$$, 'the job runs every night, as postgres');
SELECT is((SELECT rolsuper FROM pg_roles WHERE rolname = 'postgres'), false, 'postgres is no superuser, as on a hosted project');
SELECT ok(NOT has_function_privilege('anon', 'public.purge_cron_run_history()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.purge_cron_run_history()', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.purge_cron_run_history()', 'EXECUTE'), 'only the job purges');

SET LOCAL ROLE postgres;
-- Ids below zero, so they are never those of a real run.
INSERT INTO cron.job_run_details (runid, username, command, status, start_time, end_time) VALUES
  (-1, 'postgres', 'succeeded, 15 days', 'succeeded', now() - interval '15 days', now() - interval '15 days'),
  (-2, 'postgres', 'failed, 15 days', 'failed', now() - interval '15 days', now() - interval '15 days'),
  (-3, 'postgres', 'server restarted, 15 days', 'failed', now() - interval '15 days', NULL),
  (-4, 'postgres', 'still running, 15 days', 'running', now() - interval '15 days', NULL),
  (-5, 'postgres', 'succeeded, 13 days', 'succeeded', now() - interval '13 days', now() - interval '13 days'),
  (-6, 'postgres', 'server restarted, 13 days', 'failed', now() - interval '13 days', NULL);

SELECT lives_ok('SELECT public.purge_cron_run_history()', 'the purge runs as postgres');
SELECT is_empty($$SELECT command FROM cron.job_run_details WHERE runid IN (-1, -2, -3)$$, 'finished runs older than 14 days go');
SELECT results_eq($$SELECT command FROM cron.job_run_details WHERE runid < 0 ORDER BY runid DESC$$,
  ARRAY['still running, 15 days', 'succeeded, 13 days', 'server restarted, 13 days'], 'a run that is still going and younger ones stay');

SELECT * FROM finish();
ROLLBACK;
