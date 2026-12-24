-- pg_cron writes a row in cron.job_run_details for every run of every job and
-- never removes one. Finished runs go after 14 days, which is long enough to see
-- why a nightly job failed. Nothing reads older ones.
--
-- A run that the server stopped halfway has no end time, so it counts from its
-- start. One that is still going stays. The table has no index on time, so this
-- reads all of it, once a night: at about 2000 runs a day it stays small.

CREATE OR REPLACE FUNCTION public.purge_cron_run_history()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM cron.job_run_details
  WHERE status IN ('succeeded', 'failed')
    AND COALESCE(end_time, start_time) < now() - interval '14 days';
$$;

ALTER FUNCTION public.purge_cron_run_history() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_cron_run_history() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule(
    'purge-cron-run-history',
    '53 4 * * *',
    $$ SELECT public.purge_cron_run_history(); $$
);
