-- What an admin can do with reader comments (SW-708): open and close them per
-- post, approve, hide and delete, and block someone from commenting.
-- Service role only: web-admin checks that the caller is an admin (p_actor).

-- Opens or closes the comments under a post. Closing hides the comments there
-- are and keeps them. Returns 'done', 'gone' (no such post, or in the trash) or
-- 'no_comments' (a Minecraft challenge has none).
CREATE FUNCTION public.set_reader_comments_open(p_content_id uuid, p_open boolean, p_actor uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_type text;
BEGIN
  SELECT c.type INTO v_type FROM public.cms_content c WHERE c.id = p_content_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF v_type NOT IN ('blog', 'guide') THEN
    RETURN 'no_comments';
  END IF;

  IF p_open THEN
    INSERT INTO public.reader_comment_posts (content_id, opened_by) VALUES (p_content_id, p_actor) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.reader_comment_posts WHERE content_id = p_content_id;
  END IF;
  RETURN 'done';
END;
$$;

-- 'approve' shows a comment (or keeps it, after a report) and lets this
-- person's next ones through. 'hide' and 'delete' take it off the site and make
-- their next one wait again, also when it was their only approved one.
-- p_expected is the status the admin was looking at. Returns 'done', 'gone',
-- 'changed' (another admin was first) or 'blocked' (unblock the person first).
CREATE FUNCTION public.moderate_reader_comment(p_id uuid, p_action text, p_expected text, p_actor uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_blocked_at timestamptz;
  v_status text;
BEGIN
  IF p_action NOT IN ('approve', 'hide', 'delete') OR p_action IS NULL THEN
    RAISE EXCEPTION 'reader_comment_unknown_action' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The person first, then the comment: the same order as posting.
  SELECT c.user_id INTO v_user FROM public.reader_comments c WHERE c.id = p_id;
  SELECT w.blocked_at INTO v_blocked_at FROM public.reader_commenters w WHERE w.user_id = v_user FOR UPDATE;
  SELECT c.status INTO v_status FROM public.reader_comments c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF v_status IS DISTINCT FROM p_expected THEN
    RETURN 'changed';
  END IF;
  IF p_action = 'approve' AND v_blocked_at IS NOT NULL THEN
    RETURN 'blocked';
  END IF;

  IF p_action = 'delete' THEN
    DELETE FROM public.reader_comments WHERE id = p_id;
  ELSE
    UPDATE public.reader_comments
    SET status = CASE p_action WHEN 'approve' THEN 'visible' ELSE 'hidden' END, moderated_by = p_actor, moderated_at = now()
    WHERE id = p_id;
    UPDATE public.reader_comment_reports SET handled_at = now() WHERE comment_id = p_id AND handled_at IS NULL;
  END IF;

  UPDATE public.reader_commenters
  SET trusted_at = CASE WHEN p_action = 'approve' THEN coalesce(trusted_at, now()) END
  WHERE user_id = v_user;
  RETURN 'done';
END;
$$;

-- Blocks someone from commenting and reporting, or lifts it. Their comments
-- leave the site while the block lasts and come back with it lifted; their next
-- one waits for approval. False when there is no such person.
CREATE FUNCTION public.set_reader_blocked(p_user_id uuid, p_blocked boolean, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.reader_commenters SET
    blocked_at = CASE WHEN p_blocked THEN coalesce(blocked_at, now()) END,
    blocked_by = CASE WHEN p_blocked THEN CASE WHEN blocked_at IS NULL THEN p_actor ELSE blocked_by END END,
    trusted_at = CASE WHEN p_blocked OR blocked_at IS NOT NULL THEN NULL ELSE trusted_at END
  WHERE user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_blocked THEN
    UPDATE public.reader_comment_reports r SET handled_at = now()
    FROM public.reader_comments c
    WHERE c.id = r.comment_id AND c.user_id = p_user_id AND r.handled_at IS NULL;
  END IF;
  RETURN true;
END;
$$;

-- One page (25, and one more when there is a next page) of comments for the
-- admin page. p_view: 'waiting' (oldest first), 'reported' (showing, with an
-- open report, most reported first), 'visible' or 'hidden' (newest first).
-- Comments of blocked people are in none of them: list_blocked_readers has them.
CREATE FUNCTION public.list_reader_comments_for_review(p_view text, p_page integer DEFAULT 1)
RETURNS TABLE (
  id uuid,
  body text,
  status text,
  posted_at timestamptz,
  user_id uuid,
  name text,
  content_id uuid,
  content_type text,
  title text,
  -- The post's address when its comments are showing right now, else null.
  live_slug text,
  open_reports integer
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    c.id, c.body, c.status, c.created_at, c.user_id,
    left(public.strip_hidden_characters(t.twitch_username), 60),
    c.content_id, p.type, p.title,
    CASE WHEN public.reader_comments_are_open(c.content_id) THEN live.slug END,
    reports.open::integer
  FROM public.reader_comments c
  JOIN public.reader_commenters w ON w.user_id = c.user_id AND w.blocked_at IS NULL
  JOIN public.cms_content p ON p.id = c.content_id
  LEFT JOIN public.cms_content_published live ON live.content_id = c.content_id
  LEFT JOIN public.integrations_twitch t ON t.user_id = c.user_id
  CROSS JOIN LATERAL (
    SELECT count(*) AS open FROM public.reader_comment_reports r WHERE r.comment_id = c.id AND r.handled_at IS NULL
  ) reports
  WHERE CASE WHEN p_view = 'reported' THEN c.status = 'visible' AND reports.open > 0 ELSE c.status = p_view END
  ORDER BY
    CASE WHEN p_view = 'reported' THEN reports.open END DESC,
    CASE WHEN p_view = 'waiting' THEN c.created_at END,
    c.created_at DESC,
    c.id
  LIMIT 26 OFFSET (greatest(p_page, 1) - 1) * 25;
$$;

-- Everyone who is blocked, newest first.
CREATE FUNCTION public.list_blocked_readers(p_page integer DEFAULT 1)
RETURNS TABLE (user_id uuid, name text, blocked_at timestamptz, comments integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT w.user_id, left(public.strip_hidden_characters(t.twitch_username), 60), w.blocked_at,
    (SELECT count(*)::integer FROM public.reader_comments c WHERE c.user_id = w.user_id)
  FROM public.reader_commenters w
  LEFT JOIN public.integrations_twitch t ON t.user_id = w.user_id
  WHERE w.blocked_at IS NOT NULL
  ORDER BY w.blocked_at DESC, w.user_id
  LIMIT 26 OFFSET (greatest(p_page, 1) - 1) * 25;
$$;

-- What asks for an admin: comments that wait, and showing ones with an open report.
CREATE FUNCTION public.count_reader_comments_to_review()
RETURNS TABLE (waiting integer, reported integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    count(*) FILTER (WHERE c.status = 'waiting')::integer,
    count(*) FILTER (WHERE c.status = 'visible')::integer
  FROM public.reader_comments c
  JOIN public.reader_commenters w ON w.user_id = c.user_id AND w.blocked_at IS NULL
  WHERE c.status = 'waiting'
    OR (c.status = 'visible' AND c.id IN (SELECT r.comment_id FROM public.reader_comment_reports r WHERE r.handled_at IS NULL));
$$;

REVOKE EXECUTE ON FUNCTION
  public.set_reader_comments_open(uuid, boolean, uuid),
  public.moderate_reader_comment(uuid, text, text, uuid),
  public.set_reader_blocked(uuid, boolean, uuid),
  public.list_reader_comments_for_review(text, integer),
  public.list_blocked_readers(integer),
  public.count_reader_comments_to_review()
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.set_reader_comments_open(uuid, boolean, uuid),
  public.moderate_reader_comment(uuid, text, text, uuid),
  public.set_reader_blocked(uuid, boolean, uuid),
  public.list_reader_comments_for_review(text, integer),
  public.list_blocked_readers(integer),
  public.count_reader_comments_to_review()
TO service_role;
