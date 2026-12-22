-- CMS: an AI agent proposes a change to a post, and an admin decides.
--
-- The proposal is a row of its own. The post, its live copy and the queue that
-- refreshes the site stay as they are until an admin takes it over, and then
-- only the draft changes, like with any other save.
--
-- base and proposed hold the same text fields (@repo/cms/agent/proposed-text):
-- the text the agent worked from, and that text with its changes. With both,
-- the editor can tell the agent's changes from what people wrote since.
CREATE TABLE public.cms_proposals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  content_id uuid NOT NULL REFERENCES public.cms_content(id) ON DELETE CASCADE,
  -- The names stay when the key is gone.
  agent_key_id uuid REFERENCES public.cms_agent_keys(id) ON DELETE SET NULL,
  agent_name text NOT NULL,
  -- Whose agent it is.
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  -- cms_content.content_version of the text in base.
  base_version integer NOT NULL,
  base jsonb NOT NULL,
  proposed jsonb NOT NULL,
  -- Why, in the agent's words.
  note text,
  status text NOT NULL DEFAULT 'open',
  decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cms_proposals_pkey PRIMARY KEY (id),
  CONSTRAINT cms_proposals_status_check CHECK (status IN ('open', 'taken', 'dismissed')),
  CONSTRAINT cms_proposals_decided_check CHECK ((status = 'open') = (decided_at IS NULL)),
  CONSTRAINT cms_proposals_note_check CHECK (char_length(note) <= 300)
);
CREATE INDEX cms_proposals_content_id_idx ON public.cms_proposals (content_id);
CREATE INDEX cms_proposals_agent_key_id_idx ON public.cms_proposals (agent_key_id);
CREATE INDEX cms_proposals_open_idx ON public.cms_proposals (created_at DESC) WHERE status = 'open';
CREATE INDEX cms_proposals_created_by_idx ON public.cms_proposals (created_by);
CREATE INDEX cms_proposals_decided_by_idx ON public.cms_proposals (decided_by);
-- Only the service role reads and writes these, and cms_agent as below.
ALTER TABLE public.cms_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_proposals FROM anon, authenticated;

-- An agent adds proposals. It can't change one, so it can't take its own over.
GRANT SELECT, INSERT (content_id, agent_key_id, agent_name, created_by, base_version, base, proposed, note)
  ON public.cms_proposals TO cms_agent;
CREATE POLICY cms_agent_reads ON public.cms_proposals FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_adds_proposals ON public.cms_proposals FOR INSERT TO cms_agent
  WITH CHECK (status = 'open' AND decided_by IS NULL);

-- Runs as cms_agent. p_base is what rest-api read at p_base_version: when the
-- post has other text by now, the agent has to read it again.
CREATE FUNCTION public.cms_agent_propose(
  p_key_id uuid, p_content_id uuid, p_base_version integer, p_base jsonb, p_proposed jsonb, p_note text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- Holds the key, so two proposals at once can't both be the fiftieth.
  k public.cms_agent_keys := public.cms_agent_begin_write(p_key_id);
  v_version integer;
  v_id uuid;
BEGIN
  IF (SELECT count(*) FROM public.cms_proposals WHERE agent_key_id = k.id AND status = 'open') >= 50 THEN
    RAISE EXCEPTION 'cms_agent_too_many_proposals';
  END IF;
  SELECT content_version INTO v_version FROM public.cms_content WHERE id = p_content_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  IF v_version IS DISTINCT FROM p_base_version THEN
    RAISE EXCEPTION 'cms_conflict';
  END IF;
  INSERT INTO public.cms_proposals (content_id, agent_key_id, agent_name, created_by, base_version, base, proposed, note)
  VALUES (p_content_id, k.id, k.name, k.user_id, p_base_version, p_base, p_proposed, p_note)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- An admin takes a proposal over: p_fields and p_sections are the draft with it
-- in. Saved as a restore, so what it replaces is in the history first. The text
-- that comes out of it is a version too, with the agent's name.
CREATE FUNCTION public.cms_take_proposal(
  p_proposal_id uuid, p_actor uuid, p_expected_lock_version integer, p_fields jsonb, p_sections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  p public.cms_proposals;
  v_before integer;
  v_saved jsonb;
BEGIN
  IF p_expected_lock_version IS NULL THEN
    RAISE EXCEPTION 'cms_invalid: a lock version is required';
  END IF;
  SELECT * INTO p FROM public.cms_proposals WHERE id = p_proposal_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  SELECT content_version INTO v_before FROM public.cms_content WHERE id = p.content_id;
  v_saved := public.cms_save_draft(
    p.content_id, p_actor, p_expected_lock_version, p_fields, p_sections, p_revision => 'restore'
  );
  IF (v_saved->>'content_version')::integer <> v_before THEN
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, agent_key_id, agent_name, created_at)
    SELECT p.content_id, 'manual', public.cms_content_snapshot(p.content_id), p.created_by, p.agent_key_id, p.agent_name,
      greatest(clock_timestamp(), max(r.created_at) + interval '1 microsecond')
    FROM public.cms_revisions r WHERE r.content_id = p.content_id;
  END IF;
  UPDATE public.cms_proposals SET status = 'taken', decided_by = p_actor, decided_at = now() WHERE id = p.id;
  RETURN v_saved;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_agent_propose(uuid, uuid, integer, jsonb, jsonb, text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_take_proposal(uuid, uuid, integer, jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_agent_propose(uuid, uuid, integer, jsonb, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_take_proposal(uuid, uuid, integer, jsonb, jsonb) TO service_role;

GRANT CREATE ON SCHEMA public TO cms_agent;
ALTER FUNCTION public.cms_agent_propose(uuid, uuid, integer, jsonb, jsonb, text) OWNER TO cms_agent;
REVOKE CREATE ON SCHEMA public FROM cms_agent;
