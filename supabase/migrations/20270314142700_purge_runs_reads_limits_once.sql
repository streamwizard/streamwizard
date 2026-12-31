-- The daily clean-up of the Workflow history worked out the plan limits of the
-- owner for every stored run, so with a lot of history the last batch of a night,
-- which reads all of it, ran into the statement timeout. Now each owner's days are
-- worked out once, before the runs are read. The owners come from workflows: every
-- run belongs to one, and that table is much smaller than the runs.
--
-- Same arguments and answer, same caller (the service role only, from
-- workflow-engine).

CREATE OR REPLACE FUNCTION public.purge_expired_workflow_runs(p_limit integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  -- MATERIALIZED: without it Postgres puts the limits lookup back into the join.
  WITH retention AS MATERIALIZED (
    SELECT u.user_id, (public.workflow_limits_for_user(u.user_id)).history_retention_days AS days
    FROM (SELECT DISTINCT w.user_id FROM public.workflows w) u
  ), doomed AS (
    SELECT r.id
    FROM public.workflow_runs r
    JOIN retention t ON t.user_id = r.user_id
    WHERE r.status <> 'running'
      AND r.finished_at < now() - make_interval(days => t.days)
    LIMIT p_limit
  )
  DELETE FROM public.workflow_runs r USING doomed d WHERE r.id = d.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  DELETE FROM public.workflow_waits
  WHERE (consumed_at IS NOT NULL AND consumed_at < now() - interval '1 day')
     OR expires_at < now() - interval '1 day';

  RETURN v_deleted;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.purge_expired_workflow_runs(integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_workflow_runs(integer) TO service_role;
