-- Slash commands of workflows: no two that are on with one name in the same
-- server, and no more than the plan's max_commands, also when two are switched
-- on at the same moment. The dashboard checks first and says what to do; this
-- only decides who was first.
--
-- save_workflow_version writes the trigger before it touches `enabled`, so this
-- also sees a workflow that stays on and gets another command.

SET lock_timeout = '10s';

CREATE FUNCTION public.enforce_workflow_command_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_event CONSTANT text := 'discord.command_used';
  v_name text;
  v_server text;
  v_taken boolean;
  v_on bigint;
BEGIN
  SELECT t.config ->> 'commandName', coalesce(t.config ->> 'serverId', '') INTO v_name, v_server
  FROM public.workflow_triggers t
  WHERE t.workflow_id = NEW.id AND t.event_type = c_event;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- One at a time per owner. The same lock as the cap on workflows that are on,
  -- so the two can't wait for each other.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('workflow_count:' || NEW.user_id::text, 0));

  -- A command without a server is in all of them.
  SELECT count(*),
         coalesce(bool_or(t.config ->> 'commandName' = v_name
           AND (v_server = '' OR coalesce(t.config ->> 'serverId', '') IN ('', v_server))), false)
    INTO v_on, v_taken
  FROM public.workflow_triggers t
  JOIN public.workflows w ON w.id = t.workflow_id
  WHERE t.user_id = NEW.user_id AND t.event_type = c_event AND w.enabled AND w.id <> NEW.id;

  IF v_taken OR v_on >= coalesce((public.discord_limits_for_user(NEW.user_id)).max_commands, 0) THEN
    RAISE EXCEPTION 'no room for this workflow''s slash command' USING ERRCODE = 'WF412';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_workflow_command_cap() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workflows_command_cap
  BEFORE UPDATE OF enabled ON public.workflows
  FOR EACH ROW WHEN (NEW.enabled)
  EXECUTE FUNCTION public.enforce_workflow_command_cap();

RESET lock_timeout;
