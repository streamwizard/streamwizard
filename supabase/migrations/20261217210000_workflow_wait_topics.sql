-- Workflows: "Wait for something to happen". A waiting run needs the events
-- it waits for (a follow, a chat command) even when no trigger of that
-- streamer listens to them, and the bot and rest-api only forward event types
-- the streamer's switched-on workflows listen to. listens_to holds the other
-- event types a workflow's steps wait for, written on save, so the producers
-- forward those too.

ALTER TABLE public.workflow_triggers
  ADD COLUMN IF NOT EXISTS listens_to text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(listens_to) <= 20);

-- Same function, one more argument: the event types its steps wait for.
DROP FUNCTION IF EXISTS public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid);

CREATE OR REPLACE FUNCTION public.save_workflow_version(
  p_workflow_id uuid,
  p_name text,
  p_enabled boolean,
  p_definition jsonb,
  p_schema_version integer,
  p_provider text,
  p_event_type text,
  p_trigger_type text,
  p_trigger_config jsonb,
  p_user_id uuid DEFAULT NULL,
  p_listens_to text[] DEFAULT '{}'
)
RETURNS TABLE (workflow_id uuid, version integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := coalesce(auth.uid(), CASE WHEN auth.role() = 'service_role' THEN p_user_id END);
  v_workflow uuid := p_workflow_id;
  v_version integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  IF v_workflow IS NULL THEN
    INSERT INTO public.workflows (user_id, name) VALUES (v_user, p_name) RETURNING id INTO v_workflow;
    v_version := 1;
  ELSE
    -- Lock the workflow so two saves at once can't pick the same version. RLS hides other users' rows.
    PERFORM 1 FROM public.workflows w WHERE w.id = v_workflow AND w.user_id = v_user FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'workflow not found' USING ERRCODE = 'P0002';
    END IF;
    SELECT coalesce(max(r.version), 0) + 1 INTO v_version FROM public.workflow_revisions r WHERE r.workflow_id = v_workflow;
  END IF;

  INSERT INTO public.workflow_revisions (workflow_id, version, schema_version, definition)
    VALUES (v_workflow, v_version, p_schema_version, p_definition);

  INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type, config, listens_to)
    VALUES (v_workflow, v_user, p_provider, p_event_type, p_trigger_type, p_trigger_config, coalesce(p_listens_to, '{}'))
    ON CONFLICT ON CONSTRAINT workflow_triggers_pkey DO UPDATE
      SET provider = excluded.provider, event_type = excluded.event_type,
          trigger_type = excluded.trigger_type, config = excluded.config, listens_to = excluded.listens_to;

  UPDATE public.workflows w SET name = p_name, enabled = p_enabled, current_version = v_version WHERE w.id = v_workflow;

  RETURN QUERY SELECT v_workflow, v_version;
END;
$$;
REVOKE ALL ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[]) TO authenticated, service_role;
