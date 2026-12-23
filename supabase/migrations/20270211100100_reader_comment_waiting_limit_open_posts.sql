-- A reader's waiting comments count towards their limit of three only while
-- the post still takes comments.
--
-- Comments on a post that left the site, went to the trash or had its comments
-- turned off show nowhere on the site, so their writer can't see or delete
-- them there. They stay in the admin's Waiting list and count again once the
-- post takes comments again.
--
-- The body is the one from 20261228150000 with that one count changed.

-- Posts a comment. Returns what happened:
--   'visible'     it shows right away: an admin approved this person before
--   'waiting'     an admin has to approve it first
--   'closed'      the post isn't on the site or its comments are off
--   'blocked', 'signed_out', 'no_twitch'
--   'too_fast'    5 in 10 minutes or 20 in a day
--   'too_many_waiting'  3 of theirs are waiting already, under posts that take comments
-- Text the table refuses raises check_violation: the site cleans it first.
CREATE OR REPLACE FUNCTION public.post_reader_comment(p_id uuid, p_content_id uuid, p_body text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := public.reader_comment_caller();
  v_reader public.reader_commenters;
  v_stored public.reader_comments;
  v_recent timestamptz[];
  v_status text;
BEGIN
  IF v_user IS NULL THEN
    RETURN 'signed_out';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.integrations_twitch t WHERE t.user_id = v_user) THEN
    RETURN 'no_twitch';
  END IF;

  -- One at a time per person, and never while an admin decides about them.
  INSERT INTO public.reader_commenters (user_id) VALUES (v_user) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT v_reader FROM public.reader_commenters WHERE user_id = v_user FOR UPDATE;

  SELECT * INTO v_stored FROM public.reader_comments WHERE id = p_id;
  IF FOUND THEN
    IF v_stored.user_id <> v_user OR v_stored.content_id <> p_content_id OR v_stored.body <> p_body THEN
      RAISE EXCEPTION 'reader_comment_id_taken' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN CASE v_stored.status WHEN 'visible' THEN 'visible' ELSE 'waiting' END;
  END IF;

  IF v_reader.blocked_at IS NOT NULL THEN
    RETURN 'blocked';
  END IF;
  IF NOT public.reader_comments_are_open(p_content_id) THEN
    RETURN 'closed';
  END IF;

  v_recent := ARRAY(SELECT t FROM unnest(v_reader.recent_posts) t WHERE t > now() - interval '24 hours');
  IF cardinality(v_recent) >= 20
    OR (SELECT count(*) FROM unnest(v_recent) t WHERE t > now() - interval '10 minutes') >= 5
  THEN
    RETURN 'too_fast';
  END IF;

  v_status := CASE WHEN v_reader.trusted_at IS NULL THEN 'waiting' ELSE 'visible' END;
  IF v_status = 'waiting'
    AND (
      SELECT count(*) FROM public.reader_comments c
      WHERE c.user_id = v_user AND c.status = 'waiting' AND public.reader_comments_are_open(c.content_id)
    ) >= 3
  THEN
    RETURN 'too_many_waiting';
  END IF;

  INSERT INTO public.reader_comments (id, content_id, user_id, body, status)
  VALUES (p_id, p_content_id, v_user, p_body, v_status);
  UPDATE public.reader_commenters SET recent_posts = v_recent || now() WHERE user_id = v_user;

  -- One message per post until its queue is empty again, however many follow.
  -- Without the name and the text: a Discord message stays when the account goes.
  IF v_status = 'waiting' AND NOT EXISTS (
    SELECT 1 FROM public.reader_comments c
    JOIN public.reader_commenters w ON w.user_id = c.user_id
    WHERE c.content_id = p_content_id AND c.status = 'waiting' AND w.blocked_at IS NULL AND c.id <> p_id
  ) THEN
    PERFORM public.cms_emit_content_event('content.reader_comment_waiting', p_content_id, NULL, '{}');
  END IF;

  RETURN v_status;
END;
$$;
