-- A cloud OBS instance that gets another owner loses its plugin token. The
-- foreign key of obs_plugin_instances passes the new owner on, and the token was
-- given to the owner before, so it must not open the new owner's streams. The
-- instance gets a new token at its next start (issue_cloud_plugin_token).
--
-- No code changes the owner of an instance; this covers a change by hand. The
-- trigger obs_plugin_instances_revoke_plugin_sessions (20270227100200) ends the
-- open sessions in the same statement.

SET lock_timeout = '10s';

-- Security invoker: it only changes the row that is being written.
CREATE OR REPLACE FUNCTION public.revoke_plugin_instance_of_new_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.revoked_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_plugin_instance_of_new_owner() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER obs_plugin_instances_new_owner
  BEFORE UPDATE OF user_id ON public.obs_plugin_instances
  FOR EACH ROW
  WHEN (NEW.user_id IS DISTINCT FROM OLD.user_id AND OLD.revoked_at IS NULL)
  EXECUTE FUNCTION public.revoke_plugin_instance_of_new_owner();
