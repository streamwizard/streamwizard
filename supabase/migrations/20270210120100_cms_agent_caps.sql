-- CMS: how much of an agent's work can wait, and how many keys an admin has.
--
-- At most 50 drafts of one key wait for a read, like its 50 open proposals,
-- and an admin has at most 20 keys that work at the same time.

-- What rest-api calls: the draft, and the message that one waits for a read.
-- A draft and its first version are made in one transaction, so they have the
-- same created_at: that is how the drafts a key added are told from posts it
-- only proposed a change to.
CREATE OR REPLACE FUNCTION public.cms_agent_create_draft(p_key_id uuid, p_type text, p_fields jsonb, p_sections jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  -- Checks the key and holds it, so two drafts at once can't both be the fiftieth.
  v_id uuid := public.cms_agent_insert_draft(p_key_id, p_type, p_fields, p_sections);
  k public.cms_agent_keys;
BEGIN
  SELECT * INTO k FROM public.cms_agent_keys WHERE id = p_key_id;
  -- The new one is counted too. Refusing it here takes it away again, with its count as a write.
  IF (
    SELECT count(DISTINCT c.id)
    FROM public.cms_revisions r
    JOIN public.cms_content c ON c.id = r.content_id AND c.created_at = r.created_at
    WHERE r.agent_key_id = k.id AND c.status = 'draft' AND c.review_state = 'requested' AND c.deleted_at IS NULL
  ) > 50 THEN
    RAISE EXCEPTION 'cms_agent_too_many_drafts';
  END IF;
  PERFORM public.cms_emit_content_event(
    'content.review_changed', v_id, k.user_id, jsonb_build_object('state', 'requested', 'agent_name', k.name)
  );
  RETURN v_id;
END;
$$;

-- The end is worked out here, on the clock that later checks it.
CREATE OR REPLACE FUNCTION public.cms_create_agent_key(
  p_user_id uuid,
  p_name text,
  p_public_id text,
  p_key_hash bytea,
  p_days integer
)
RETURNS TABLE (id uuid, expires_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT public.check_user_role(p_user_id, 'admin') THEN
    RAISE EXCEPTION 'cms_invalid: only an admin can have an agent key';
  END IF;
  -- One at a time per admin, so two keys at once can't both be the twentieth.
  PERFORM pg_advisory_xact_lock(hashtextextended('cms_agent_keys:' || p_user_id::text, 0));
  IF (
    SELECT count(*) FROM public.cms_agent_keys a
    WHERE a.user_id = p_user_id AND a.revoked_at IS NULL AND a.expires_at > now()
  ) >= 20 THEN
    RAISE EXCEPTION 'cms_agent_too_many_keys';
  END IF;
  RETURN QUERY
    INSERT INTO public.cms_agent_keys AS k (user_id, name, public_id, key_hash, expires_at)
    VALUES (p_user_id, p_name, p_public_id, p_key_hash, now() + make_interval(hours => p_days * 24))
    RETURNING k.id, k.expires_at;
END;
$$;
