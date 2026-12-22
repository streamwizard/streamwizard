-- Workflows: the plan's limit also counts after a downgrade. Extra workflows
-- are switched off (nothing is deleted): the ones changed last stay on, and
-- the streamer can swap which ones are on.

-- Why a workflow is off when the streamer didn't switch it off.
ALTER TABLE public.workflows
  ADD COLUMN IF NOT EXISTS off_reason text CHECK (off_reason IN ('plan_limit'));

-- No more workflows on than the plan allows, however the row is written.
CREATE OR REPLACE FUNCTION public.enforce_workflow_enabled_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max integer;
  v_on integer;
BEGIN
  -- One at a time per owner, so two switches at once can't both pass the count.
  PERFORM pg_advisory_xact_lock(hashtextextended('workflow_count:' || NEW.user_id::text, 0));
  SELECT (public.workflow_limits_for_user(NEW.user_id)).max_workflows INTO v_max;
  SELECT count(*) INTO v_on FROM public.workflows w WHERE w.user_id = NEW.user_id AND w.enabled AND w.id <> NEW.id;
  IF v_on >= coalesce(v_max, 0) THEN
    RAISE EXCEPTION 'workflow on limit reached' USING ERRCODE = 'WF402';
  END IF;
  NEW.off_reason := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_workflow_enabled_cap() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS workflows_enabled_cap ON public.workflows;
CREATE TRIGGER workflows_enabled_cap
  BEFORE UPDATE OF enabled ON public.workflows
  FOR EACH ROW WHEN (NEW.enabled AND NOT OLD.enabled)
  EXECUTE FUNCTION public.enforce_workflow_enabled_cap();

-- Run by the engine every hour. A plan can also end by date, so there is no
-- one row change to hang this on. Someone whose paid period ended less than 2
-- days ago is left alone: a renewal can come in late.
CREATE OR REPLACE FUNCTION public.switch_off_workflows_over_limit()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH ranked AS (
    SELECT w.id, w.user_id, row_number() OVER (PARTITION BY w.user_id ORDER BY w.updated_at DESC, w.id) AS place
    FROM public.workflows w
    WHERE w.enabled
  ), owners AS (
    SELECT r.user_id, (public.workflow_limits_for_user(r.user_id)).max_workflows AS max_on
    FROM ranked r
    GROUP BY r.user_id
    -- Nobody under the smallest plan's limit needs a lookup.
    HAVING count(*) > (SELECT min(l.max_workflows) FROM public.workflow_plan_limits l)
      AND NOT EXISTS (
        SELECT 1 FROM public.user_subscriptions s
        WHERE s.user_id = r.user_id
          AND s.status IN ('active', 'trialing', 'past_due')
          AND s.current_period_end BETWEEN now() - interval '2 days' AND now()
      )
  )
  UPDATE public.workflows w
  SET enabled = false, off_reason = 'plan_limit'
  FROM ranked r JOIN owners o ON o.user_id = r.user_id
  WHERE w.id = r.id AND r.place > o.max_on;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.switch_off_workflows_over_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.switch_off_workflows_over_limit() TO service_role;
