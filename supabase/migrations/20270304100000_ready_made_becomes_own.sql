-- A ready-made workflow (20270303100000) is free next to the plan's number of
-- workflows, so nobody may turn one into a workflow of their own that way. It
-- stays ready-made while a command starts it and it has no step more than it
-- came with: other texts, settings and an order of their own are fine, and so
-- is taking a step out and putting it back. With more in it, it becomes the
-- streamer's own workflow and counts, if the plan has room.
--
-- A streamer may write these tables and call save_workflow_version straight
-- through PostgREST, so the database decides this, and only our server makes one.

SET lock_timeout = '10s';

ALTER TABLE public.workflows ADD COLUMN ready_made_steps text[];

COMMENT ON COLUMN public.workflows.ready_made_steps IS
  'The type of every step a ready-made workflow came with, what starts it included. With more than these it becomes the streamer''s own.';

-- The type of every step, what starts it included. "End" isn't a step.
CREATE FUNCTION public.workflow_step_types(p_definition jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT ARRAY(SELECT node ->> 'type' FROM jsonb_array_elements(p_definition -> 'nodes') AS node WHERE node ->> 'type' <> 'flow.end')
$$;
REVOKE ALL ON FUNCTION public.workflow_step_types(jsonb) FROM PUBLIC, anon, authenticated;

UPDATE public.workflows w
SET ready_made_steps = coalesce((
  SELECT public.workflow_step_types(r.definition) FROM public.workflow_revisions r WHERE r.workflow_id = w.id AND r.version = w.current_version
), '{}')
WHERE w.ready_made IS NOT NULL;

ALTER TABLE public.workflows
  ADD CONSTRAINT workflows_ready_made_steps_check CHECK ((ready_made IS NULL) = (ready_made_steps IS NULL));

-- ---------------------------------------------------------------------------
-- What a workflow is made for only changes to "their own", and then it counts.
-- ---------------------------------------------------------------------------

DROP TRIGGER workflows_keep_ready_made ON public.workflows;

CREATE TRIGGER workflows_keep_ready_made
  BEFORE UPDATE OF ready_made, ready_made_steps ON public.workflows
  FOR EACH ROW WHEN (
    NEW.ready_made IS NOT NULL
    AND (NEW.ready_made IS DISTINCT FROM OLD.ready_made OR NEW.ready_made_steps IS DISTINCT FROM OLD.ready_made_steps)
  )
  EXECUTE FUNCTION public.keep_workflow_ready_made();

CREATE TRIGGER workflows_count_cap_on_own
  BEFORE UPDATE OF ready_made ON public.workflows
  FOR EACH ROW WHEN (OLD.ready_made IS NOT NULL AND NEW.ready_made IS NULL)
  EXECUTE FUNCTION public.enforce_workflow_count_cap();

CREATE FUNCTION public.refuse_ready_made_from_browser()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- No role: a migration.
  IF coalesce(auth.role(), 'service_role') <> 'service_role' THEN
    RAISE EXCEPTION 'only the server makes a ready-made workflow' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refuse_ready_made_from_browser() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workflows_ready_made_from_server
  BEFORE INSERT ON public.workflows
  FOR EACH ROW WHEN (NEW.ready_made IS NOT NULL)
  EXECUTE FUNCTION public.refuse_ready_made_from_browser();

-- The bot reads what starts a workflow from this table, and an owner may write it.
CREATE FUNCTION public.keep_ready_made_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = NEW.workflow_id AND w.ready_made IS NOT NULL) THEN
    RAISE EXCEPTION 'a command starts a ready-made workflow' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_ready_made_trigger() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workflow_triggers_keep_ready_made
  BEFORE INSERT OR UPDATE ON public.workflow_triggers
  FOR EACH ROW WHEN (NEW.event_type <> 'command.used' OR NEW.trigger_type <> 'command.used')
  EXECUTE FUNCTION public.keep_ready_made_trigger();

-- ---------------------------------------------------------------------------
-- save_workflow_version decides it, and says so (became_own). The rest is as it was.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer, text);

CREATE FUNCTION public.save_workflow_version(
  p_workflow_id uuid,
  p_name text,
  -- Null: leave On/Off as it is (a new workflow starts off).
  p_enabled boolean,
  p_definition jsonb,
  p_schema_version integer,
  p_provider text,
  p_event_type text,
  p_trigger_type text,
  p_trigger_config jsonb,
  p_user_id uuid DEFAULT NULL,
  p_listens_to text[] DEFAULT '{}',
  p_overlay_items text[] DEFAULT '{}',
  -- The version the edits were made on. Null: save whatever is there now.
  p_expected_version integer DEFAULT NULL,
  -- Which ready-made command a new workflow is for. Service role only.
  p_ready_made text DEFAULT NULL
)
RETURNS TABLE (workflow_id uuid, version integer, enabled boolean, became_own boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := coalesce(auth.uid(), CASE WHEN auth.role() = 'service_role' THEN p_user_id END);
  v_workflow uuid := p_workflow_id;
  v_current integer;
  v_version integer;
  v_enabled boolean;
  v_became_own boolean := false;
  v_ready_made_steps text[];
  v_steps text[];
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  IF v_workflow IS NULL THEN
    IF p_ready_made IS NOT NULL THEN
      v_steps := public.workflow_step_types(p_definition);
    END IF;
    INSERT INTO public.workflows (user_id, name, ready_made, ready_made_steps)
      VALUES (v_user, p_name, p_ready_made, v_steps)
      RETURNING id INTO v_workflow;
  ELSE
    -- Lock the workflow so two saves at once can't both pass the version check.
    SELECT w.current_version, w.ready_made_steps INTO v_current, v_ready_made_steps FROM public.workflows w WHERE w.id = v_workflow AND w.user_id = v_user FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'workflow not found' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_version IS NOT NULL AND v_current IS DISTINCT FROM p_expected_version THEN
      RAISE EXCEPTION 'workflow changed since it was loaded' USING ERRCODE = 'WF409';
    END IF;
    -- Something else starts it, or it has a step more than it came with. EXCEPT ALL
    -- counts: two chat messages don't fit in one.
    IF v_ready_made_steps IS NOT NULL AND (
      p_event_type <> 'command.used' OR p_trigger_type <> 'command.used'
      OR EXISTS (SELECT unnest(public.workflow_step_types(p_definition)) EXCEPT ALL SELECT unnest(v_ready_made_steps))
    ) THEN
      UPDATE public.workflows w SET ready_made = NULL, ready_made_steps = NULL WHERE w.id = v_workflow;
      v_became_own := true;
    END IF;
  END IF;
  SELECT coalesce(max(r.version), 0) + 1 INTO v_version FROM public.workflow_revisions r WHERE r.workflow_id = v_workflow;

  INSERT INTO public.workflow_revisions (workflow_id, version, schema_version, definition)
    VALUES (v_workflow, v_version, p_schema_version, p_definition);

  INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type, config, listens_to)
    VALUES (v_workflow, v_user, p_provider, p_event_type, p_trigger_type, p_trigger_config, coalesce(p_listens_to, '{}'))
    ON CONFLICT ON CONSTRAINT workflow_triggers_pkey DO UPDATE
      SET provider = excluded.provider, event_type = excluded.event_type,
          trigger_type = excluded.trigger_type, config = excluded.config, listens_to = excluded.listens_to;

  DELETE FROM public.workflow_resource_refs f WHERE f.workflow_id = v_workflow AND f.kind = 'overlay_item';
  INSERT INTO public.workflow_resource_refs (workflow_id, kind, ref_id)
    SELECT DISTINCT v_workflow, 'overlay_item', item FROM unnest(p_overlay_items) AS item WHERE item <> '' LIMIT 100;

  UPDATE public.workflows w
    SET name = p_name, enabled = coalesce(p_enabled, w.enabled), current_version = v_version
    WHERE w.id = v_workflow
    RETURNING w.enabled INTO v_enabled;

  PERFORM public.prune_workflow_revisions(v_workflow);

  RETURN QUERY SELECT v_workflow, v_version, v_enabled, v_became_own;
END;
$$;
REVOKE ALL ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer, text) TO authenticated, service_role;

RESET lock_timeout;
