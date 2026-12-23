-- A Cloud OBS plan says how many instances its owner may have
-- (plans.limits.max_instances). The database holds new instances to it, so two
-- launches at the same moment can't both get through.
--
-- The limit is read from the plan the instance is launched under
-- (obs_instances.subscription_id); rest-api sets that to the owner's active
-- Cloud OBS plan before it stores the row. A row without a subscription, or
-- under a plan that names no limit, is not counted against one.
--
-- Every instance the owner has counts, whatever its status: a stopped instance
-- is started again from the dashboard, never replaced by a new one.
--
-- Security invoker: only the service role inserts instances (the browser roles
-- hold no INSERT on obs_instances), and it reads all three tables.

CREATE OR REPLACE FUNCTION public.enforce_obs_instance_plan_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_max integer;
BEGIN
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p.limits -> 'max_instances') = 'number'
              THEN pg_catalog.floor((p.limits ->> 'max_instances')::numeric)::integer END
    INTO v_max
    FROM public.user_subscriptions s
    JOIN public.plans p ON p.id = s.plan_id
   WHERE s.id = NEW.subscription_id;

  IF v_max IS NULL THEN
    RETURN NEW;
  END IF;

  -- One launch at a time per owner, so the count below is exact.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('obs_instances:' || NEW.user_id::text, 0));

  IF (SELECT count(*) FROM public.obs_instances WHERE user_id = NEW.user_id) >= v_max THEN
    -- The message is matched by isObsInstanceLimitError
    -- (packages/supabase/src/queries/obs-nodes/instances.ts).
    RAISE EXCEPTION 'obs_instance_limit_reached' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_obs_instance_plan_limit() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER obs_instances_plan_limit
  BEFORE INSERT ON public.obs_instances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_obs_instance_plan_limit();
