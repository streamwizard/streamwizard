-- What a reader can do with comments (SW-708): read, post, delete their own and
-- report someone else's.
--
-- Security definer, because the tables give browser roles nothing. Who is
-- asking comes from auth.uid() and never from an argument. Every rule is
-- checked here, so calling a function without our site in between changes
-- nothing. Signed-out visitors can't call them at all: the site reads for them
-- with the service role, which has no auth.uid() and so gets what everyone may
-- see.

-- The caller, or null when they are signed out, banned or already deleted. A
-- session outlives a ban or a deletion by up to an hour.
CREATE FUNCTION public.reader_comment_caller()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT u.id
  FROM public.users u
  JOIN auth.users a ON a.id = u.id
  WHERE u.id = (SELECT auth.uid()) AND (a.banned_until IS NULL OR a.banned_until <= now());
$$;

-- An admin opened the comments, and the post is on the site right now. Drafts,
-- unpublished posts and posts in the trash have no published copy.
CREATE FUNCTION public.reader_comments_are_open(p_content_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.reader_comment_posts o
    JOIN public.cms_content_published p ON p.content_id = o.content_id
    WHERE o.content_id = p_content_id AND p.type IN ('blog', 'guide')
  );
$$;

-- One page (20) of a post's comments, newest first, with the caller's own
-- comments that others don't see:
--   { open, has_more, viewer: { name, blocked } | null,
--     comments: [{ id, name, team, body, posted_at, state, mine }] }
-- This is everything the public gets to know. Other people's comments are only
-- ever 'visible'; 'waiting' and 'hidden' are states of your own.
-- The name is the Twitch name and nothing else: users.name can be an email
-- address. team is true for our admins, whatever anyone calls themselves.
CREATE FUNCTION public.read_reader_comments(p_content_id uuid, p_page integer DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_page_size constant integer := 20;
  v_user uuid := public.reader_comment_caller();
  v_comments jsonb;
  v_viewer jsonb;
BEGIN
  IF NOT public.reader_comments_are_open(p_content_id) THEN
    RETURN jsonb_build_object('open', false, 'has_more', false, 'viewer', NULL, 'comments', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(x) - 'place' ORDER BY x.place), '[]'::jsonb) INTO v_comments
  FROM (
    SELECT
      row_number() OVER (ORDER BY c.created_at DESC, c.id) AS place,
      c.id,
      left(public.strip_hidden_characters(t.twitch_username), 60) AS name,
      EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = c.user_id AND r.role = 'admin') AS team,
      c.body,
      c.created_at AS posted_at,
      CASE WHEN w.blocked_at IS NOT NULL THEN 'hidden' ELSE c.status END AS state,
      c.user_id IS NOT DISTINCT FROM v_user AS mine
    FROM public.reader_comments c
    JOIN public.reader_commenters w ON w.user_id = c.user_id
    JOIN public.integrations_twitch t ON t.user_id = c.user_id
    JOIN auth.users a ON a.id = c.user_id
    WHERE c.content_id = p_content_id
      AND (
        c.user_id = v_user
        OR (c.status = 'visible' AND w.blocked_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= now()))
      )
    ORDER BY c.created_at DESC, c.id
    LIMIT c_page_size + 1
    OFFSET (least(greatest(p_page, 1), 50) - 1) * c_page_size
  ) x;

  IF v_user IS NOT NULL THEN
    SELECT jsonb_build_object(
      'name', (SELECT left(public.strip_hidden_characters(t.twitch_username), 60)
               FROM public.integrations_twitch t WHERE t.user_id = v_user),
      'blocked', EXISTS (
        SELECT 1 FROM public.reader_commenters w WHERE w.user_id = v_user AND w.blocked_at IS NOT NULL
      )
    ) INTO v_viewer;
  END IF;

  RETURN jsonb_build_object(
    'open', true,
    'has_more', jsonb_array_length(v_comments) > c_page_size,
    'viewer', v_viewer,
    'comments', v_comments - c_page_size
  );
END;
$$;

-- Posts a comment. Returns what happened:
--   'visible'     it shows right away: an admin approved this person before
--   'waiting'     an admin has to approve it first
--   'closed'      the post isn't on the site or its comments are off
--   'blocked', 'signed_out', 'no_twitch'
--   'too_fast'    5 in 10 minutes or 20 in a day
--   'too_many_waiting'  3 of theirs are waiting already
-- Text the table refuses raises check_violation: the site cleans it first.
CREATE FUNCTION public.post_reader_comment(p_id uuid, p_content_id uuid, p_body text)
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
    AND (SELECT count(*) FROM public.reader_comments c WHERE c.user_id = v_user AND c.status = 'waiting') >= 3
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

-- Deletes one of the caller's own comments, whatever its state, also when they
-- are blocked or the post is gone. False when it isn't there or isn't theirs.
CREATE FUNCTION public.delete_own_reader_comment(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.reader_comments WHERE id = p_id AND user_id = (SELECT auth.uid());
  RETURN FOUND;
END;
$$;

-- Reports a comment the caller can see and didn't write. Once per person: a
-- second time changes nothing and says the same. Returns 'reported', 'gone',
-- 'own', 'blocked', 'signed_out' or 'too_fast' (20 in a day).
CREATE FUNCTION public.report_reader_comment(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := public.reader_comment_caller();
  v_reader public.reader_commenters;
  c public.reader_comments;
BEGIN
  IF v_user IS NULL THEN
    RETURN 'signed_out';
  END IF;

  INSERT INTO public.reader_commenters (user_id) VALUES (v_user) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT v_reader FROM public.reader_commenters WHERE user_id = v_user FOR UPDATE;
  IF v_reader.blocked_at IS NOT NULL THEN
    RETURN 'blocked';
  END IF;

  -- Locked, so that of two first reports only one sends a message.
  SELECT x.* INTO c FROM public.reader_comments x
  JOIN public.reader_commenters w ON w.user_id = x.user_id
  WHERE x.id = p_id AND x.status = 'visible' AND w.blocked_at IS NULL
    AND public.reader_comments_are_open(x.content_id)
  FOR UPDATE OF x;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF c.user_id = v_user THEN
    RETURN 'own';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reader_comment_reports r WHERE r.comment_id = p_id AND r.user_id = v_user) THEN
    RETURN 'reported';
  END IF;
  IF (SELECT count(*) FROM public.reader_comment_reports r
      WHERE r.user_id = v_user AND r.created_at > now() - interval '24 hours') >= 20
  THEN
    RETURN 'too_fast';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.reader_comment_reports r WHERE r.comment_id = p_id AND r.handled_at IS NULL) THEN
    PERFORM public.cms_emit_content_event('content.reader_comment_reported', c.content_id, NULL, '{}');
  END IF;
  INSERT INTO public.reader_comment_reports (comment_id, user_id) VALUES (p_id, v_user);
  RETURN 'reported';
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.reader_comment_caller(),
  public.reader_comments_are_open(uuid)
FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION
  public.read_reader_comments(uuid, integer),
  public.post_reader_comment(uuid, uuid, text),
  public.delete_own_reader_comment(uuid),
  public.report_reader_comment(uuid)
FROM public, anon;
GRANT EXECUTE ON FUNCTION
  public.read_reader_comments(uuid, integer),
  public.post_reader_comment(uuid, uuid, text),
  public.delete_own_reader_comment(uuid),
  public.report_reader_comment(uuid)
TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_reader_comments(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_comments_are_open(uuid) TO service_role;
