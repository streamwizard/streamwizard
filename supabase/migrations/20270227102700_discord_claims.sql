-- How a process takes work out of the Discord queues. Two copies of an app run
-- side by side during a deploy, so each function locks what it hands out
-- (FOR UPDATE SKIP LOCKED), stamps claimed_at and counts an attempt. Whoever
-- gets a row finishes it, or sets next_attempt_at and clears claimed_at. A
-- claim that is never finished can be taken again: posts and timed messages
-- after 1 minute, roles and viewers after 5.
--
-- New work is only handed out for servers that may start things
-- (active_discord_servers). Closing work, the end of a post and a role that has
-- to come off, is handed out for every server the bot is still in.

-- Posts: the state of the returned row says what to do.
--   sending  send it (again), with the same nonce
--   live     the stream is over (ended_at): change or delete the message
--   failed   given up just now, 3 minutes after the first try: show a problem
CREATE FUNCTION public.claim_discord_alert_posts(p_limit integer DEFAULT 50)
RETURNS SETOF public.discord_alert_posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers('alerts') s);
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT p.id, p.state = 'sending' AND p.first_tried_at <= now() - interval '3 minutes' AS too_late
    FROM public.discord_alert_posts p
    WHERE p.next_attempt_at <= now()
      AND (p.claimed_at IS NULL OR p.claimed_at <= now() - interval '1 minute')
      AND ((p.state = 'sending' AND p.guild_id = ANY (v_active))
        OR (p.state = 'live' AND p.ended_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.discord_servers s WHERE s.guild_id = p.guild_id AND s.removed_at IS NULL)))
    ORDER BY p.next_attempt_at, p.id
    LIMIT p_limit
    FOR UPDATE OF p SKIP LOCKED
  )
  UPDATE public.discord_alert_posts p
  SET state = CASE WHEN due.too_late THEN 'failed' ELSE p.state END,
      claimed_at = CASE WHEN due.too_late THEN NULL ELSE now() END,
      attempts = p.attempts + CASE WHEN due.too_late THEN 0 ELSE 1 END
  FROM due
  WHERE p.id = due.id
  RETURNING p.*;
END;
$$;

CREATE FUNCTION public.claim_discord_clip_posts(p_limit integer DEFAULT 50)
RETURNS SETOF public.discord_clip_posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers('clips') s);
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT p.rule_id, p.twitch_clip_id, p.first_tried_at <= now() - interval '3 minutes' AS too_late
    FROM public.discord_clip_posts p
    WHERE p.state = 'sending'
      AND p.next_attempt_at <= now()
      AND (p.claimed_at IS NULL OR p.claimed_at <= now() - interval '1 minute')
      AND p.guild_id = ANY (v_active)
    ORDER BY p.next_attempt_at, p.rule_id, p.twitch_clip_id
    LIMIT p_limit
    FOR UPDATE OF p SKIP LOCKED
  )
  UPDATE public.discord_clip_posts p
  SET state = CASE WHEN due.too_late THEN 'failed' ELSE p.state END,
      claimed_at = CASE WHEN due.too_late THEN NULL ELSE now() END,
      attempts = p.attempts + CASE WHEN due.too_late THEN 0 ELSE 1 END
  FROM due
  WHERE p.rule_id = due.rule_id AND p.twitch_clip_id = due.twitch_clip_id
  RETURNING p.*;
END;
$$;

-- Also turns a waiting recap whose time has come into 'sending'. One that is
-- more than 12 hours late is left: nobody wants last week's recap when a server
-- comes back.
CREATE FUNCTION public.claim_discord_recap_posts(p_limit integer DEFAULT 20)
RETURNS SETOF public.discord_recap_posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers('recap') s);
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT p.guild_id, p.stream_id,
      p.state = 'sending' AND p.first_tried_at <= now() - interval '3 minutes' AS too_late
    FROM public.discord_recap_posts p
    WHERE p.guild_id = ANY (v_active)
      AND ((p.state = 'waiting' AND p.due_at <= now() AND p.due_at > now() - interval '12 hours')
        OR (p.state = 'sending' AND p.next_attempt_at <= now()
          AND (p.claimed_at IS NULL OR p.claimed_at <= now() - interval '1 minute')))
    ORDER BY p.due_at, p.guild_id, p.stream_id
    LIMIT p_limit
    FOR UPDATE OF p SKIP LOCKED
  )
  UPDATE public.discord_recap_posts p
  SET state = CASE WHEN due.too_late THEN 'failed' ELSE 'sending' END,
      claimed_at = CASE WHEN due.too_late THEN NULL ELSE now() END,
      attempts = p.attempts + CASE WHEN due.too_late THEN 0 ELSE 1 END,
      first_tried_at = coalesce(p.first_tried_at, now()),
      next_attempt_at = CASE WHEN p.state = 'waiting' THEN now() ELSE p.next_attempt_at END
  FROM due
  WHERE p.guild_id = due.guild_id AND p.stream_id = due.stream_id
  RETURNING p.*;
END;
$$;

-- Timed messages whose next_run_at has come. first_tried_at is the first try of
-- this run: 3 minutes later the run is over, and the caller moves next_run_at on.
CREATE FUNCTION public.claim_discord_message_schedules(p_limit integer DEFAULT 20)
RETURNS SETOF public.discord_message_schedules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers() s);
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id
    FROM public.discord_message_schedules m
    WHERE m.enabled
      AND m.next_run_at <= now()
      AND (m.claimed_at IS NULL OR m.claimed_at <= now() - interval '1 minute')
      AND m.guild_id = ANY (v_active)
    ORDER BY m.next_run_at, m.id
    LIMIT p_limit
    FOR UPDATE OF m SKIP LOCKED
  )
  UPDATE public.discord_message_schedules m
  SET claimed_at = now(), attempts = m.attempts + 1, first_tried_at = coalesce(m.first_tried_at, now())
  FROM due
  WHERE m.id = due.id
  RETURNING m.*;
END;
$$;

-- Viewers whose Twitch status has to be looked at, at most p_per_server of one
-- server, so one large server or one expired Twitch login doesn't hold up the
-- others. Only servers with a rule for followers, subs, VIPs or moderators.
CREATE FUNCTION public.claim_discord_server_viewers(p_limit integer DEFAULT 500, p_per_server integer DEFAULT 100)
RETURNS TABLE (guild_id text, discord_user_id text, twitch_user_id text, twitch_login text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH due AS (
    SELECT v.guild_id, v.discord_user_id, v.next_check_at,
      row_number() OVER (PARTITION BY v.guild_id ORDER BY v.next_check_at, v.discord_user_id) AS place
    FROM public.discord_server_viewers v
    WHERE v.next_check_at <= now()
      AND (v.claimed_at IS NULL OR v.claimed_at <= now() - interval '5 minutes')
      AND v.guild_id IN (
        SELECT s.guild_id FROM public.active_discord_servers('twitch_roles') s
        WHERE EXISTS (SELECT 1 FROM public.discord_role_rules r WHERE r.guild_id = s.guild_id AND r.kind <> 'reward'))
  ), picked AS (
    -- Asked again on the row itself: another process may just have taken it.
    SELECT v.guild_id, v.discord_user_id
    FROM public.discord_server_viewers v
    JOIN due d ON d.guild_id = v.guild_id AND d.discord_user_id = v.discord_user_id
    WHERE d.place <= p_per_server
      AND v.next_check_at <= now()
      AND (v.claimed_at IS NULL OR v.claimed_at <= now() - interval '5 minutes')
    ORDER BY d.next_check_at, v.guild_id, v.discord_user_id
    LIMIT p_limit
    FOR UPDATE OF v SKIP LOCKED
  ), taken AS (
    UPDATE public.discord_server_viewers v
    SET claimed_at = now()
    FROM picked p
    WHERE v.guild_id = p.guild_id AND v.discord_user_id = p.discord_user_id
    RETURNING v.guild_id, v.discord_user_id
  )
  SELECT t.guild_id, t.discord_user_id, l.twitch_user_id, l.twitch_login
  FROM taken t
  JOIN public.discord_viewer_links l ON l.discord_user_id = t.discord_user_id;
$$;

-- Roles to put on ('give') and to take off ('take'). First moves the grants
-- whose moment has come, so one call every few seconds runs the whole queue:
--   waiting -> give   the person is linked and in the server now
--   ended             the time is up, or a Twitch role of somebody who left
--   take -> done      another open grant wants the same role on that person
CREATE FUNCTION public.claim_discord_role_grants(p_limit integer DEFAULT 50, p_per_server integer DEFAULT 25)
RETURNS SETOF public.discord_role_grants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers() s);
BEGIN
  -- One process moves them at a time. The other one goes straight to the queue.
  IF pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('claim_discord_role_grants', 0)) THEN
    WITH ready AS (
      SELECT g.id, v.discord_user_id
      FROM public.discord_role_grants g
      CROSS JOIN LATERAL (
        SELECT coalesce(g.discord_user_id, (
          SELECT l.discord_user_id FROM public.discord_viewer_links l WHERE l.twitch_user_id = g.twitch_user_id)) AS id
      ) person
      JOIN public.discord_server_viewers v ON v.guild_id = g.guild_id AND v.discord_user_id = person.id
      WHERE g.state = 'waiting'
        AND (g.give_before IS NULL OR g.give_before > now())
        AND (g.expires_at IS NULL OR g.expires_at > now())
        AND g.guild_id = ANY (v_active)
    )
    UPDATE public.discord_role_grants g
    SET state = 'give', discord_user_id = ready.discord_user_id, already_had = NULL,
        attempts = 0, claimed_at = NULL, next_attempt_at = now()
    FROM ready
    WHERE g.id = ready.id AND g.state = 'waiting';

    -- Locked first: a redemption may be adding days at this moment.
    PERFORM public.end_discord_grants(ARRAY(
      SELECT g.id FROM public.discord_role_grants g
      WHERE g.state IN ('waiting', 'give', 'active') AND g.expires_at <= now()
      FOR UPDATE SKIP LOCKED));
    PERFORM public.end_discord_grants(ARRAY(
      SELECT g.id FROM public.discord_role_grants g
      WHERE g.state = 'give' AND g.source = 'twitch' AND NOT EXISTS (
        SELECT 1 FROM public.discord_server_viewers v
        WHERE v.guild_id = g.guild_id AND v.discord_user_id = g.discord_user_id)));

    UPDATE public.discord_role_grants g
    SET state = 'done'
    WHERE g.state = 'take'
      AND EXISTS (
        SELECT 1 FROM public.discord_role_grants o
        WHERE o.guild_id = g.guild_id AND o.discord_user_id = g.discord_user_id AND o.role_id = g.role_id
          AND o.id <> g.id AND o.state = 'active');
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT g.id, g.next_attempt_at,
      row_number() OVER (PARTITION BY g.guild_id ORDER BY g.next_attempt_at, g.id) AS place
    FROM public.discord_role_grants g
    JOIN public.discord_servers s ON s.guild_id = g.guild_id AND s.removed_at IS NULL
    WHERE g.state IN ('give', 'take')
      AND g.next_attempt_at <= now()
      AND (g.claimed_at IS NULL OR g.claimed_at <= now() - interval '5 minutes')
      AND (g.state = 'take' OR g.guild_id = ANY (v_active))
      -- About to be given for another reason: that one goes first.
      AND NOT (g.state = 'take' AND EXISTS (
        SELECT 1 FROM public.discord_role_grants o
        WHERE o.guild_id = g.guild_id AND o.discord_user_id = g.discord_user_id AND o.role_id = g.role_id
          AND o.id <> g.id AND o.state = 'give' AND o.guild_id = ANY (v_active)))
  ), picked AS (
    -- Asked again on the row itself: another process may just have taken it.
    SELECT g.id
    FROM public.discord_role_grants g
    JOIN due d ON d.id = g.id
    WHERE d.place <= p_per_server
      AND g.state IN ('give', 'take')
      AND g.next_attempt_at <= now()
      AND (g.claimed_at IS NULL OR g.claimed_at <= now() - interval '5 minutes')
    ORDER BY d.next_attempt_at, g.id
    LIMIT p_limit
    FOR UPDATE OF g SKIP LOCKED
  )
  UPDATE public.discord_role_grants g
  SET claimed_at = now(), attempts = g.attempts + 1
  FROM picked p
  WHERE g.id = p.id
  RETURNING g.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_discord_alert_posts(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_discord_clip_posts(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_discord_recap_posts(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_discord_message_schedules(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_discord_server_viewers(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_discord_role_grants(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_discord_alert_posts(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_discord_clip_posts(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_discord_recap_posts(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_discord_message_schedules(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_discord_server_viewers(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_discord_role_grants(integer, integer) TO service_role;
