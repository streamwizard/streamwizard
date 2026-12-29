-- More about a streamer's Discord server: which emoji people react with, answers
-- and files, how many people were in voice at once, boosts, and who leaves soon.
-- Still totals, without anybody's id.
--
-- And, behind a switch of its own that is off until the streamer turns it on:
-- how much each member writes, reacts and talks per day. That goes in
-- discord_daily_activity, the table our own server has always used, so
-- /privacy, the export and the deletion of an account already know it. It never
-- has a channel, an hour or a word of what somebody wrote. In a streamer's
-- server it goes after 90 days, when the member leaves or says no, and when the
-- switch goes off.

SET lock_timeout = '10s';
ALTER TABLE public.discord_server_settings
  ADD COLUMN IF NOT EXISTS analytics_members_enabled boolean NOT NULL DEFAULT false,
  -- Whether everybody in the server may ask for the list with /leaderboard.
  ADD COLUMN IF NOT EXISTS analytics_leaderboard_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.discord_analytics_days
  -- Out of leaves: who joined less than a week before.
  ADD COLUMN IF NOT EXISTS left_early integer NOT NULL DEFAULT 0,
  -- Out of messages: answers to another one, ones with a picture or file, and ones in a thread.
  ADD COLUMN IF NOT EXISTS replies integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS files integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS thread_messages integer NOT NULL DEFAULT 0,
  -- The most people talking at the same time.
  ADD COLUMN IF NOT EXISTS voice_peak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS boosts integer,
  -- How many members did something. Null: nobody was counted one by one that day.
  ADD COLUMN IF NOT EXISTS active_members integer;
RESET lock_timeout;

-- Counting per member is a part of the counting, and the list for everybody a part of that.
CREATE FUNCTION public.keep_discord_analytics_switches()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.analytics_members_enabled := NEW.analytics_members_enabled AND NEW.analytics_enabled;
  NEW.analytics_leaderboard_enabled := NEW.analytics_leaderboard_enabled AND NEW.analytics_members_enabled;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_discord_analytics_switches() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discord_server_settings_analytics_switches
  BEFORE INSERT OR UPDATE ON public.discord_server_settings
  FOR EACH ROW EXECUTE FUNCTION public.keep_discord_analytics_switches();

-- Off means gone.
CREATE FUNCTION public.erase_discord_member_numbers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.discord_daily_activity WHERE guild_id = NEW.guild_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.erase_discord_member_numbers() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discord_server_settings_members_off
  AFTER UPDATE ON public.discord_server_settings
  FOR EACH ROW WHEN (OLD.analytics_members_enabled AND NOT NEW.analytics_members_enabled)
  EXECUTE FUNCTION public.erase_discord_member_numbers();

-- What people react with. The emoji itself, or one of a server the way Discord writes it: <:name:id>.
CREATE TABLE public.discord_analytics_emoji_days (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  day date NOT NULL,
  emoji text NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 80),
  times integer NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, day, emoji)
);
CREATE INDEX discord_analytics_emoji_days_day_idx ON public.discord_analytics_emoji_days (day);
ALTER TABLE public.discord_analytics_emoji_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_analytics_emoji_days FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_analytics_emoji_days TO service_role;

-- The same as in 20270307100000, with more in the list of each server:
--   "left_early", "replies", "files", "thread_messages", "voice_peak", "boosts",
--   "emoji": [{"emoji", "times"}],
--   "people": [{"id", "messages", "reactions", "voice_seconds"}]
-- People are only saved where the streamer counts per member, and never who said no.
CREATE OR REPLACE FUNCTION public.add_discord_activity(p_batch_id uuid, p_at timestamptz, p_servers jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_server record;
  v_total record;
  v_live record;
  v_stream_id text;
  v_day date;
  v_active integer;
BEGIN
  INSERT INTO public.discord_analytics_batches (id) VALUES (p_batch_id) ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Always in the same order, so two bots wait for each other instead of getting stuck.
  FOR v_server IN
    SELECT s.guild_id, s.user_id, x.analytics_time_zone AS zone, x.analytics_members_enabled AS per_member,
      c.seconds, c.members, c.joins, c.leaves, c.left_early, c.replies, c.files, c.thread_messages, c.voice_peak, c.boosts,
      COALESCE(c.channels, '[]') AS channels, COALESCE(c.emoji, '[]') AS emoji, COALESCE(c.people, '[]') AS people
    FROM jsonb_to_recordset(p_servers)
      AS c(guild_id text, seconds integer, members integer, joins integer, leaves integer, left_early integer, replies integer,
        files integer, thread_messages integer, voice_peak integer, boosts integer, channels jsonb, emoji jsonb, people jsonb)
    JOIN public.active_discord_servers('analytics') s ON s.guild_id = c.guild_id
    JOIN public.discord_server_settings x ON x.guild_id = s.guild_id
    ORDER BY s.guild_id
    -- Somebody who switches the counting per member off waits for this, so nothing is added after it is erased.
    FOR SHARE OF x
  LOOP
    v_day := (p_at AT TIME ZONE v_server.zone)::date;

    SELECT COALESCE(sum(c.messages), 0)::integer AS messages, COALESCE(sum(c.reactions), 0)::integer AS reactions,
      COALESCE(sum(c.voice_seconds), 0)::integer AS voice_seconds
    INTO v_total
    FROM jsonb_to_recordset(v_server.channels) AS c(messages integer, reactions integer, voice_seconds integer);

    -- Were they live at that moment?
    SELECT l.stream_id, l.title, l.stream_started_at
    INTO v_live
    FROM public.integrations_twitch t
    JOIN public.broadcaster_live_status l ON l.broadcaster_id = t.twitch_user_id
    WHERE t.user_id = v_server.user_id AND l.stream_id IS NOT NULL AND l.stream_started_at <= p_at
      AND (l.is_live OR l.stream_ended_at >= p_at)
    ORDER BY l.stream_started_at DESC
    LIMIT 1;

    INSERT INTO public.discord_analytics_hours AS h (guild_id, hour_at, messages, voice_seconds, counted_seconds)
    VALUES (v_server.guild_id, date_trunc('hour', p_at, 'UTC'), v_total.messages, v_total.voice_seconds, v_server.seconds)
    ON CONFLICT (guild_id, hour_at) DO UPDATE SET
      messages = h.messages + EXCLUDED.messages,
      voice_seconds = h.voice_seconds + EXCLUDED.voice_seconds,
      counted_seconds = h.counted_seconds + EXCLUDED.counted_seconds;

    v_active := NULL;
    IF v_server.per_member THEN
      INSERT INTO public.discord_daily_activity AS a (guild_id, user_id, activity_date, messages_sent, reactions_added, voice_seconds)
      SELECT v_server.guild_id, p.id, v_day, COALESCE(sum(p.messages), 0), COALESCE(sum(p.reactions), 0), COALESCE(sum(p.voice_seconds), 0)
      FROM jsonb_to_recordset(v_server.people) AS p(id text, messages integer, reactions integer, voice_seconds integer)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.discord_activity_opt_outs o WHERE o.guild_id = v_server.guild_id AND o.user_id = p.id)
      GROUP BY p.id
      ORDER BY p.id
      ON CONFLICT (guild_id, user_id, activity_date) DO UPDATE SET
        messages_sent = a.messages_sent + EXCLUDED.messages_sent,
        reactions_added = a.reactions_added + EXCLUDED.reactions_added,
        voice_seconds = a.voice_seconds + EXCLUDED.voice_seconds;
      IF v_server.people = '[]' THEN
        v_active := 0;
      ELSE
        SELECT count(*) INTO v_active FROM public.discord_daily_activity a
        WHERE a.guild_id = v_server.guild_id AND a.activity_date = v_day;
      END IF;
    END IF;

    INSERT INTO public.discord_analytics_days AS d
      (guild_id, day, messages, reactions, voice_seconds, joins, leaves, members, counted_seconds,
       live_seconds, live_messages, live_voice_seconds,
       left_early, replies, files, thread_messages, voice_peak, boosts, active_members)
    VALUES (v_server.guild_id, v_day, v_total.messages, v_total.reactions, v_total.voice_seconds,
      COALESCE(v_server.joins, 0), COALESCE(v_server.leaves, 0), v_server.members, v_server.seconds,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_server.seconds END,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_total.messages END,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_total.voice_seconds END,
      COALESCE(v_server.left_early, 0), COALESCE(v_server.replies, 0), COALESCE(v_server.files, 0),
      COALESCE(v_server.thread_messages, 0), COALESCE(v_server.voice_peak, 0), v_server.boosts, v_active)
    ON CONFLICT (guild_id, day) DO UPDATE SET
      messages = d.messages + EXCLUDED.messages,
      reactions = d.reactions + EXCLUDED.reactions,
      voice_seconds = d.voice_seconds + EXCLUDED.voice_seconds,
      joins = d.joins + EXCLUDED.joins,
      leaves = d.leaves + EXCLUDED.leaves,
      members = COALESCE(EXCLUDED.members, d.members),
      counted_seconds = d.counted_seconds + EXCLUDED.counted_seconds,
      live_seconds = d.live_seconds + EXCLUDED.live_seconds,
      live_messages = d.live_messages + EXCLUDED.live_messages,
      live_voice_seconds = d.live_voice_seconds + EXCLUDED.live_voice_seconds,
      left_early = d.left_early + EXCLUDED.left_early,
      replies = d.replies + EXCLUDED.replies,
      files = d.files + EXCLUDED.files,
      thread_messages = d.thread_messages + EXCLUDED.thread_messages,
      voice_peak = GREATEST(d.voice_peak, EXCLUDED.voice_peak),
      boosts = COALESCE(EXCLUDED.boosts, d.boosts),
      -- Somebody who left or said no is gone from the rows, but was there that day.
      active_members = GREATEST(d.active_members, EXCLUDED.active_members);

    INSERT INTO public.discord_analytics_channel_days AS k (guild_id, day, channel_id, messages, reactions, voice_seconds)
    SELECT v_server.guild_id, v_day, c.id, COALESCE(sum(c.messages), 0), COALESCE(sum(c.reactions), 0), COALESCE(sum(c.voice_seconds), 0)
    FROM jsonb_to_recordset(v_server.channels) AS c(id text, messages integer, reactions integer, voice_seconds integer)
    GROUP BY c.id
    ORDER BY c.id
    ON CONFLICT (guild_id, day, channel_id) DO UPDATE SET
      messages = k.messages + EXCLUDED.messages,
      reactions = k.reactions + EXCLUDED.reactions,
      voice_seconds = k.voice_seconds + EXCLUDED.voice_seconds;

    INSERT INTO public.discord_analytics_emoji_days AS e (guild_id, day, emoji, times)
    SELECT v_server.guild_id, v_day, j.emoji, sum(j.times)
    FROM jsonb_to_recordset(v_server.emoji) AS j(emoji text, times integer)
    GROUP BY j.emoji
    ORDER BY j.emoji
    ON CONFLICT (guild_id, day, emoji) DO UPDATE SET times = e.times + EXCLUDED.times;

    CONTINUE WHEN v_live.stream_id IS NULL;

    -- The row of this stream, or of the part before it when it dropped for a moment.
    SELECT r.stream_id INTO v_stream_id
    FROM public.discord_analytics_streams r
    WHERE r.guild_id = v_server.guild_id
      AND (r.stream_id = v_live.stream_id
        OR (r.ended_at >= v_live.stream_started_at - interval '30 minutes' AND r.started_at <= v_live.stream_started_at))
    ORDER BY r.stream_id = v_live.stream_id DESC, r.ended_at DESC
    LIMIT 1;

    INSERT INTO public.discord_analytics_streams AS r (guild_id, stream_id, title, started_at, ended_at, messages, voice_seconds, joins)
    VALUES (v_server.guild_id, COALESCE(v_stream_id, v_live.stream_id), left(v_live.title, 300),
      GREATEST(v_live.stream_started_at, p_at - make_interval(secs => v_server.seconds)), p_at,
      v_total.messages, v_total.voice_seconds, COALESCE(v_server.joins, 0))
    ON CONFLICT (guild_id, stream_id) DO UPDATE SET
      title = COALESCE(EXCLUDED.title, r.title),
      ended_at = GREATEST(r.ended_at, EXCLUDED.ended_at),
      messages = r.messages + EXCLUDED.messages,
      voice_seconds = r.voice_seconds + EXCLUDED.voice_seconds,
      joins = r.joins + EXCLUDED.joins;
  END LOOP;
  RETURN true;
END;
$$;

-- What people react with most.
CREATE FUNCTION public.discord_analytics_top_emoji(p_guild_id text, p_from date, p_to date, p_limit integer)
RETURNS TABLE (emoji text, times bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.emoji, sum(e.times)
  FROM public.discord_analytics_emoji_days e
  WHERE e.guild_id = p_guild_id AND e.day BETWEEN p_from AND p_to
  GROUP BY e.emoji
  ORDER BY 2 DESC, 1
  LIMIT p_limit;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_top_emoji(text, date, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_top_emoji(text, date, date, integer) TO service_role;

-- The first p_limit members of each list: messages, reactions, time in voice and days. Somebody can be in more than one.
CREATE FUNCTION public.discord_analytics_top_members(p_guild_id text, p_from date, p_to date, p_limit integer)
RETURNS TABLE (user_id text, messages bigint, reactions bigint, voice_seconds bigint, active_days bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH totals AS (
    SELECT a.user_id, sum(a.messages_sent) AS messages, sum(a.reactions_added) AS reactions, sum(a.voice_seconds) AS voice_seconds, count(*) AS active_days
    FROM public.discord_daily_activity a
    WHERE a.guild_id = p_guild_id AND a.activity_date BETWEEN p_from AND p_to
    GROUP BY a.user_id
  ), ranked AS (
    SELECT t.*,
      row_number() OVER (ORDER BY t.messages DESC, t.user_id) AS by_messages,
      row_number() OVER (ORDER BY t.reactions DESC, t.user_id) AS by_reactions,
      row_number() OVER (ORDER BY t.voice_seconds DESC, t.user_id) AS by_voice,
      row_number() OVER (ORDER BY t.active_days DESC, t.messages DESC, t.user_id) AS by_days
    FROM totals t
  )
  SELECT r.user_id, r.messages, r.reactions, r.voice_seconds, r.active_days
  FROM ranked r
  WHERE LEAST(r.by_messages, r.by_reactions, r.by_voice, r.by_days) <= p_limit
  ORDER BY r.by_messages;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_top_members(text, date, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_top_members(text, date, date, integer) TO service_role;

-- How many members did something on one day, on two, and so on.
CREATE FUNCTION public.discord_analytics_member_groups(p_guild_id text, p_from date, p_to date)
RETURNS TABLE (active_days bigint, members bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.days, count(*)
  FROM (
    SELECT count(*) AS days
    FROM public.discord_daily_activity a
    WHERE a.guild_id = p_guild_id AND a.activity_date BETWEEN p_from AND p_to
    GROUP BY a.user_id
  ) d
  GROUP BY d.days
  ORDER BY d.days;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_member_groups(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_member_groups(text, date, date) TO service_role;

-- What one member has, and their place in the server. No row when nothing was counted.
CREATE FUNCTION public.discord_analytics_member_rank(p_guild_id text, p_user_id text, p_from date, p_to date)
RETURNS TABLE (messages bigint, reactions bigint, voice_seconds bigint, active_days bigint, messages_rank bigint, voice_rank bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH totals AS (
    SELECT a.user_id, sum(a.messages_sent) AS messages, sum(a.reactions_added) AS reactions, sum(a.voice_seconds) AS voice_seconds, count(*) AS active_days
    FROM public.discord_daily_activity a
    WHERE a.guild_id = p_guild_id AND a.activity_date BETWEEN p_from AND p_to
    GROUP BY a.user_id
  )
  SELECT me.messages, me.reactions, me.voice_seconds, me.active_days,
    (SELECT count(*) + 1 FROM totals t WHERE t.messages > me.messages),
    (SELECT count(*) + 1 FROM totals t WHERE t.voice_seconds > me.voice_seconds)
  FROM totals me
  WHERE me.user_id = p_user_id;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_member_rank(text, text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_member_rank(text, text, date, date) TO service_role;

-- For who left while the bot was away: only the people in p_member_ids are still there.
CREATE FUNCTION public.forget_departed_discord_members(p_guild_id text, p_member_ids text[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.discord_daily_activity a
  WHERE a.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = a.user_id);
$$;
REVOKE ALL ON FUNCTION public.forget_departed_discord_members(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forget_departed_discord_members(text, text[]) TO service_role;

-- Hours and what is counted per member stay 90 days, everything else 24 months.
CREATE OR REPLACE FUNCTION public.purge_discord_analytics(p_batch integer DEFAULT 20000)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.discord_analytics_hours WHERE (guild_id, hour_at) IN (
    SELECT o.guild_id, o.hour_at FROM public.discord_analytics_hours o
    WHERE o.hour_at < now() - interval '91 days' ORDER BY o.hour_at LIMIT p_batch);
  DELETE FROM public.discord_analytics_channel_days WHERE (guild_id, day, channel_id) IN (
    SELECT o.guild_id, o.day, o.channel_id FROM public.discord_analytics_channel_days o
    WHERE o.day < (now() - interval '24 months')::date ORDER BY o.day LIMIT p_batch);
  DELETE FROM public.discord_analytics_days WHERE (guild_id, day) IN (
    SELECT o.guild_id, o.day FROM public.discord_analytics_days o
    WHERE o.day < (now() - interval '24 months')::date ORDER BY o.day LIMIT p_batch);
  DELETE FROM public.discord_analytics_streams WHERE (guild_id, stream_id) IN (
    SELECT o.guild_id, o.stream_id FROM public.discord_analytics_streams o
    WHERE o.ended_at < now() - interval '24 months' ORDER BY o.ended_at LIMIT p_batch);
  DELETE FROM public.discord_analytics_emoji_days WHERE (guild_id, day, emoji) IN (
    SELECT o.guild_id, o.day, o.emoji FROM public.discord_analytics_emoji_days o
    WHERE o.day < (now() - interval '24 months')::date ORDER BY o.day LIMIT p_batch);
  -- Our own server isn't in discord_servers, and keeps its own period.
  DELETE FROM public.discord_daily_activity WHERE id IN (
    SELECT a.id FROM public.discord_servers s
    JOIN public.discord_daily_activity a ON a.guild_id = s.guild_id
    WHERE a.activity_date < (now() - interval '91 days')::date ORDER BY a.activity_date LIMIT p_batch);
  DELETE FROM public.discord_analytics_batches WHERE id IN (
    SELECT o.id FROM public.discord_analytics_batches o
    WHERE o.created_at < now() - interval '2 days' ORDER BY o.created_at LIMIT p_batch);
END;
$$;
