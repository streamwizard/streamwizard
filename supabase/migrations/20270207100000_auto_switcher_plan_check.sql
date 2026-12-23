-- The auto switcher belongs to Cloud OBS. The dashboard's server actions ask
-- get_product_access('cloud_obs') before they save; the database now asks the
-- same function for every write a signed-in user makes to their own row, so
-- the answer is the same whichever way the write arrives.
--
-- With a plan that may start things (active or trialing, period not over):
-- every write the policies allow. Without one: only releasing a hold, because
-- stopping always works (the deck stays open on a past_due plan). Deleting
-- the row is not checked here either: a user's own data can always go.
--
-- Server code (rest-api, web-admin) writes with the service role after its own
-- check and is not checked again here, like migrations and the account wipe.
--
-- Security invoker: the signed-in user may already call get_product_access.

CREATE OR REPLACE FUNCTION public.enforce_auto_switcher_plan()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  -- The hold, and updated_at, which obs_auto_switcher_configs_updated_at sets.
  c_release_columns CONSTANT text[] :=
    ARRAY['override_scene_uuid', 'override_scene_name', 'override_expires_at', 'updated_at'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- A release: the hold is cleared and nothing else changes.
  IF TG_OP = 'UPDATE'
     AND NEW.override_scene_uuid IS NULL
     AND NEW.override_scene_name IS NULL
     AND NEW.override_expires_at IS NULL
     AND (pg_catalog.to_jsonb(NEW) - c_release_columns) = (pg_catalog.to_jsonb(OLD) - c_release_columns) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.get_product_access('cloud_obs') a WHERE a.can_interact) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'auto switcher settings need an active Cloud OBS plan'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_auto_switcher_plan() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER obs_auto_switcher_configs_plan_check
  BEFORE INSERT OR UPDATE ON public.obs_auto_switcher_configs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_auto_switcher_plan();
