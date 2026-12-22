-- Workflows: a run that is still busy is no longer marked failed. The sweep
-- used to look only at when a run started, but one wait can last 24 hours and
-- a run can hold several, so a healthy run can be older than the cut-off. It
-- now goes by the last thing that happened: the newest logged step (a wait is
-- logged when it starts), or the start if nothing was logged yet. A run with a
-- wait that is still open and hasn't run out is left alone.

CREATE OR REPLACE FUNCTION public.fail_orphaned_workflow_runs(p_older_than interval DEFAULT interval '26 hours')
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.workflow_runs r
  SET status = 'failed', finished_at = now(), error = 'This run stopped unexpectedly.'
  WHERE r.status = 'running'
    -- A step never comes before the start, so this narrows the scan (workflow_runs_running_idx).
    AND r.started_at < now() - p_older_than
    AND coalesce((SELECT max(s.at) FROM public.workflow_run_steps s WHERE s.run_id = r.id), r.started_at) < now() - p_older_than
    AND NOT EXISTS (
      SELECT 1 FROM public.workflow_waits w
      WHERE w.run_id = r.id AND w.consumed_at IS NULL AND w.expires_at > now()
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.fail_orphaned_workflow_runs(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_orphaned_workflow_runs(interval) TO service_role;
