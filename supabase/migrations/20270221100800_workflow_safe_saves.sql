-- Workflows: saving a version goes through save_workflow_version only.
--
-- - The last 10 versions of a workflow are kept (for going back to one), plus
--   any older one a run is still busy with. The rest is deleted on save and
--   by the engine's daily retention job.
-- - A save names the version it was made from. When someone saved in the
--   meantime (another tab), it is refused with WF409 instead of overwriting.
-- - A save without p_enabled leaves On/Off as it is.
-- - A save records the overlay items its steps use (workflow_resource_refs),
--   so the overlay editor can warn before one is deleted.
--
-- The function runs with more rights so users need no direct write on
-- versions and refs; it checks the owner itself on every path.

DROP POLICY IF EXISTS "owners add revisions" ON public.workflow_revisions;
DROP POLICY IF EXISTS "admins read revisions" ON public.workflow_revisions;
REVOKE INSERT ON public.workflow_revisions FROM authenticated;

DROP POLICY IF EXISTS "owners manage their resource refs" ON public.workflow_resource_refs;
REVOKE INSERT, UPDATE, DELETE ON public.workflow_resource_refs FROM authenticated;
CREATE POLICY "owners read their resource refs"
  ON public.workflow_resource_refs FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_resource_refs.workflow_id AND w.user_id = (SELECT auth.uid())));

-- Deletes the versions past the last 10 that no busy run needs, of one
-- workflow or (null) of all. A save always takes the next number, so the last
-- 10 are the ones above current_version - 10.
CREATE OR REPLACE FUNCTION public.prune_workflow_revisions(p_workflow_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.workflow_revisions r
  USING public.workflows w
  WHERE w.id = r.workflow_id
    AND (p_workflow_id IS NULL OR w.id = p_workflow_id)
    AND r.version <= w.current_version - 10
    AND NOT EXISTS (
      SELECT 1 FROM public.workflow_runs run
      WHERE run.workflow_id = r.workflow_id AND run.version = r.version AND run.status = 'running'
    );
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION public.prune_workflow_revisions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_workflow_revisions(uuid) TO service_role;

DROP FUNCTION IF EXISTS public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[]);

CREATE OR REPLACE FUNCTION public.save_workflow_version(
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
  p_expected_version integer DEFAULT NULL
)
RETURNS TABLE (workflow_id uuid, version integer, enabled boolean)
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
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  IF v_workflow IS NULL THEN
    INSERT INTO public.workflows (user_id, name) VALUES (v_user, p_name) RETURNING id INTO v_workflow;
  ELSE
    -- Lock the workflow so two saves at once can't both pass the version check.
    SELECT w.current_version INTO v_current FROM public.workflows w WHERE w.id = v_workflow AND w.user_id = v_user FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'workflow not found' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_version IS NOT NULL AND v_current IS DISTINCT FROM p_expected_version THEN
      RAISE EXCEPTION 'workflow changed since it was loaded' USING ERRCODE = 'WF409';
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

  RETURN QUERY SELECT v_workflow, v_version, v_enabled;
END;
$$;
REVOKE ALL ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer) TO authenticated, service_role;
