-- Comments and review requests reach the Discord log channel, as the platform
-- events content.commented and content.review_changed.
--
--   The event is written in the same transaction as the comment or the review
--   state, so there is one event per comment, and none without one.
--   Sending the same comment again (same id) returns the stored one: no second
--   comment and no second event.
--   Only the Discord accounts of admins can be mentioned. The bot allows the
--   ids listed in mention_discord_ids to be notified, and nobody else.

-- Queues a content.* event about a post. Never raises: the comment or review
-- it is about has to be stored whatever happens here.
-- p_mentions are StreamWizard user ids. Whoever isn't an admin, has no Discord
-- linked or is p_actor is left out.
CREATE FUNCTION public.cms_emit_content_event(
  p_event_type text,
  p_content_id uuid,
  p_actor uuid,
  p_extra jsonb,
  p_mentions uuid[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_actor jsonb;
  v_mentions jsonb;
  v_payload jsonb;
BEGIN
  v_actor := public.platform_event_identity(p_actor);

  SELECT coalesce(jsonb_agg(DISTINCT d.discord_user_id), '[]'::jsonb) INTO v_mentions
  FROM public.user_roles r
  JOIN public.integrations_discord d ON d.user_id = r.user_id
  WHERE r.role = 'admin' AND r.user_id = ANY (p_mentions) AND r.user_id IS DISTINCT FROM p_actor;

  SELECT jsonb_build_object(
    'content_id', c.id,
    'content_type', c.type,
    'title', c.title,
    'slug', c.slug,
    'actor_twitch_username', v_actor->'twitch_username',
    'actor_avatar_url', v_actor->'avatar_url',
    'mention_discord_ids', v_mentions
  ) || p_extra INTO STRICT v_payload
  FROM public.cms_content c WHERE c.id = p_content_id;

  PERFORM public.emit_platform_event(p_event_type, NULL, p_actor, v_payload);
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'cms_emit_content_event(%) failed: %', p_event_type, SQLERRM;
END;
$$;

-- Stores a comment and queues its event. p_id comes from the browser, which
-- sends the same one when it tries again. p_section is the heading's text, for
-- the event only.
CREATE FUNCTION public.cms_add_comment(
  p_id uuid,
  p_content_id uuid,
  p_author uuid,
  p_body text,
  p_section_id uuid DEFAULT NULL,
  p_anchor text DEFAULT NULL,
  p_parent_id uuid DEFAULT NULL,
  p_section text DEFAULT NULL,
  p_mentions uuid[] DEFAULT '{}'
)
RETURNS public.cms_comments
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_comments;
BEGIN
  INSERT INTO public.cms_comments (id, content_id, section_id, anchor, parent_id, body, created_by)
  VALUES (p_id, p_content_id, p_section_id, p_anchor, p_parent_id, p_body, p_author)
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO c;

  IF NOT FOUND THEN
    SELECT * INTO c FROM public.cms_comments
    WHERE id = p_id AND content_id = p_content_id AND created_by = p_author AND body = p_body;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_comment_id_taken' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN c;
  END IF;

  PERFORM public.cms_emit_content_event('content.commented', p_content_id, p_author, jsonb_build_object(
    'comment_id', c.id,
    'reply', c.parent_id IS NOT NULL,
    'section', p_section,
    'excerpt', left(p_body, 200) || CASE WHEN char_length(p_body) > 200 THEN '…' ELSE '' END
  ), p_mentions);
  RETURN c;
END;
$$;

-- Rewritten from its definition in 20261223150000, with the event. Only the two
-- states that ask something of someone have one, and only when the state
-- changes: setting it again isn't news.
CREATE OR REPLACE FUNCTION public.cms_set_review_state(p_content_id uuid, p_state text, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_before text;
BEGIN
  SELECT review_state INTO v_before FROM public.cms_content
  WHERE id = p_content_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.cms_content SET
    review_state = p_state,
    reviewed_by = CASE WHEN p_state IN ('changes', 'approved') THEN p_actor END,
    reviewed_at = CASE WHEN p_state IN ('changes', 'approved') THEN now() END
  WHERE id = p_content_id;

  IF p_state IN ('requested', 'changes') AND p_state <> v_before THEN
    PERFORM public.cms_emit_content_event(
      'content.review_changed', p_content_id, p_actor, jsonb_build_object('state', p_state)
    );
  END IF;
  RETURN true;
END;
$$;

-- Access: service role only, like the tables.
REVOKE EXECUTE ON FUNCTION
  public.cms_emit_content_event(text, uuid, uuid, jsonb, uuid[]),
  public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[]),
  public.cms_set_review_state(uuid, text, uuid)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.cms_emit_content_event(text, uuid, uuid, jsonb, uuid[]),
  public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[]),
  public.cms_set_review_state(uuid, text, uuid)
TO service_role;
