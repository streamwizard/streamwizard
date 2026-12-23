-- A reader who deletes their own comment while a report on it is still open
-- has their next comment wait for an admin again.
--
-- A report asks an admin to read a comment. When its writer deletes it first,
-- the comment and its reports are gone, as they asked, and nobody read it. So
-- the next one from this person is read before it shows, the same as after an
-- admin hides or deletes a comment. Deleting a comment nobody reported, or one
-- an admin kept after a report, changes nothing for its writer.

-- Deletes one of the caller's own comments, whatever its state, also when they
-- are blocked or the post is gone. False when it isn't there or isn't theirs.
CREATE OR REPLACE FUNCTION public.delete_own_reader_comment(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := (SELECT auth.uid());
  v_reported boolean;
BEGIN
  IF v_user IS NULL THEN
    RETURN false;
  END IF;

  -- The person first, then the comment: the same order as posting.
  PERFORM 1 FROM public.reader_commenters w WHERE w.user_id = v_user FOR UPDATE;
  PERFORM 1 FROM public.reader_comments c WHERE c.id = p_id AND c.user_id = v_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Asked once the comment is locked: a report locks it too, so none is missed.
  v_reported := EXISTS (
    SELECT 1 FROM public.reader_comment_reports r WHERE r.comment_id = p_id AND r.handled_at IS NULL
  );

  DELETE FROM public.reader_comments WHERE id = p_id AND user_id = v_user;
  IF v_reported THEN
    UPDATE public.reader_commenters SET trusted_at = NULL WHERE user_id = v_user;
  END IF;
  RETURN true;
END;
$$;
