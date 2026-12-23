-- An admin's decision about a reader comment says which comment it is about:
-- the one posted at the time on their screen.
--
-- A comment's id comes from the reader's browser, and there is no editing: a
-- comment with another text was posted at another time. So the decision now
-- carries the posting time the admin was looking at (p_posted_at, as
-- list_reader_comments_for_review returned it), next to the status. A comment
-- under that id that was posted at any other time is not the one they read:
-- the answer is 'gone' and nothing changes.
--
-- The old signature goes: a decision always says what it is about.
DROP FUNCTION public.moderate_reader_comment(uuid, text, text, uuid);

-- 'approve' shows a comment (or keeps it, after a report) and lets this
-- person's next ones through. 'hide' and 'delete' take it off the site and make
-- their next one wait again, also when it was their only approved one.
-- p_expected is the status the admin was looking at, p_posted_at when the
-- comment they read was posted. Returns 'done', 'gone' (no such comment, or
-- not the one they read), 'changed' (another admin was first) or 'blocked'
-- (unblock the person first).
CREATE FUNCTION public.moderate_reader_comment(
  p_id uuid,
  p_action text,
  p_expected text,
  p_posted_at timestamptz,
  p_actor uuid
)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_blocked_at timestamptz;
  v_status text;
  v_posted_at timestamptz;
  v_writer uuid;
BEGIN
  IF p_action NOT IN ('approve', 'hide', 'delete') OR p_action IS NULL THEN
    RAISE EXCEPTION 'reader_comment_unknown_action' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The person first, then the comment: the same order as posting.
  SELECT c.user_id INTO v_user FROM public.reader_comments c WHERE c.id = p_id;
  SELECT w.blocked_at INTO v_blocked_at FROM public.reader_commenters w WHERE w.user_id = v_user FOR UPDATE;
  SELECT c.status, c.created_at, c.user_id INTO v_status, v_posted_at, v_writer
  FROM public.reader_comments c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  -- Another comment under this id, or one by someone we didn't lock.
  IF v_posted_at IS DISTINCT FROM p_posted_at OR v_writer IS DISTINCT FROM v_user THEN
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

REVOKE EXECUTE ON FUNCTION public.moderate_reader_comment(uuid, text, text, timestamptz, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_reader_comment(uuid, text, text, timestamptz, uuid) TO service_role;
