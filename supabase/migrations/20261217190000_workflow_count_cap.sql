-- Workflows: the plan's workflow count is enforced by the database too, not
-- only by the dashboard's create action. Owners may write public.workflows
-- straight through PostgREST (RLS), so without this a script could create
-- more workflows than the plan allows. The dashboard checks first and shows
-- a friendly message; this is the backstop.

CREATE OR REPLACE FUNCTION public.enforce_workflow_count_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max integer;
  v_count integer;
BEGIN
  -- One insert at a time per owner, so two parallel inserts can't both pass the count.
  PERFORM pg_advisory_xact_lock(hashtextextended('workflow_count:' || NEW.user_id::text, 0));
  SELECT (public.workflow_limits_for_user(NEW.user_id)).max_workflows INTO v_max;
  SELECT count(*) INTO v_count FROM public.workflows w WHERE w.user_id = NEW.user_id;
  IF v_count >= coalesce(v_max, 0) THEN
    RAISE EXCEPTION 'workflow limit reached' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_workflow_count_cap() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS workflows_count_cap ON public.workflows;
CREATE TRIGGER workflows_count_cap
  BEFORE INSERT ON public.workflows
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workflow_count_cap();
