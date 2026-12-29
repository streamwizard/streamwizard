-- The page of a server is full on its first day: when the counting starts, the
-- bot reads the messages of the 30 days before once and adds them up the same
-- way. Only totals. Discord doesn't keep who talked, joined or left, so that
-- counts from the start on, and the time that was only read back stays apart.

-- How much of the hour or day was read back: the messages are known, the rest isn't.
ALTER TABLE public.discord_analytics_hours ADD COLUMN read_seconds integer NOT NULL DEFAULT 0;
ALTER TABLE public.discord_analytics_days
  ADD COLUMN read_seconds integer NOT NULL DEFAULT 0,
  -- Out of read_seconds: while the streamer was live.
  ADD COLUMN live_read_seconds integer NOT NULL DEFAULT 0;

-- One row per server, made once: starting the counting again reads nothing.
CREATE TABLE public.discord_analytics_history (
  guild_id text PRIMARY KEY REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  -- What is read: up to the moment the bot started counting.
  from_at timestamptz NOT NULL,
  until_at timestamptz NOT NULL,
  -- Null until the bot knows how many there are.
  channels_total integer,
  -- What is saved already, so a restart of the bot goes on where it was.
  done_channels text[] NOT NULL DEFAULT '{}',
  finished_at timestamptz
);
CREATE INDEX discord_analytics_history_open_idx ON public.discord_analytics_history (guild_id) WHERE finished_at IS NULL;
ALTER TABLE public.discord_analytics_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_analytics_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_analytics_history TO service_role;

-- Prepares the days that will be read, with the streams we know of. Does
-- nothing for a server that had this, or that doesn't count.
CREATE FUNCTION public.open_discord_history(p_guild_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone text;
  v_user_id uuid;
  v_from timestamptz;
  v_until timestamptz;
BEGIN
  SELECT x.analytics_time_zone, s.user_id INTO v_zone, v_user_id
  FROM public.active_discord_servers('analytics') s
  JOIN public.discord_server_settings x ON x.guild_id = s.guild_id
  WHERE s.guild_id = p_guild_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- What was counted already isn't read again.
  SELECT LEAST(now(), min(h.hour_at)) INTO v_until FROM public.discord_analytics_hours h WHERE h.guild_id = p_guild_id;
  -- 30 whole days, or from the day the server was made: that is in its id.
  v_from := LEAST(v_until, GREATEST(
    ((v_until AT TIME ZONE v_zone)::date - 30)::timestamp AT TIME ZONE v_zone,
    to_timestamp(((p_guild_id::bigint >> 22) + 1420070400000) / 1000.0)));

  INSERT INTO public.discord_analytics_history (guild_id, from_at, until_at) VALUES (p_guild_id, v_from, v_until)
  ON CONFLICT (guild_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.discord_analytics_hours AS h (guild_id, hour_at, read_seconds)
  SELECT p_guild_id, g.hour_at, extract(epoch FROM LEAST(g.hour_at + interval '1 hour', v_until) - GREATEST(g.hour_at, v_from))::integer
  FROM generate_series(date_trunc('hour', v_from, 'UTC'), v_until, interval '1 hour') AS g(hour_at)
  WHERE g.hour_at < v_until
  ON CONFLICT (guild_id, hour_at) DO UPDATE SET read_seconds = EXCLUDED.read_seconds;

  -- A stream ends where its last number of viewers was. One that dropped for a moment is one stream.
  WITH parts AS (
    SELECT v.stream_id, v.started_at, c.recorded_at AS ended_at, c.title
    FROM public.integrations_twitch t
    JOIN public.vods v ON v.broadcaster_id = t.twitch_user_id
    CROSS JOIN LATERAL (
      SELECT n.recorded_at, n.title FROM public.stream_viewer_counts n
      WHERE n.stream_id = v.stream_id ORDER BY n.offset_seconds DESC LIMIT 1) c
    WHERE t.user_id = v_user_id AND v.started_at < v_until AND c.recorded_at > v_from AND c.recorded_at > v.started_at
  ), marked AS (
    SELECT p.*, p.started_at > max(p.ended_at) OVER (ORDER BY p.started_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) + interval '30 minutes' AS is_new
    FROM parts p
  ), numbered AS (
    SELECT m.*, count(*) FILTER (WHERE m.is_new) OVER (ORDER BY m.started_at) AS nr FROM marked m
  )
  INSERT INTO public.discord_analytics_streams AS r (guild_id, stream_id, title, started_at, ended_at)
  SELECT p_guild_id, (array_agg(n.stream_id ORDER BY n.started_at))[1], left((array_agg(n.title ORDER BY n.started_at DESC))[1], 300),
    GREATEST(min(n.started_at), v_from), LEAST(max(n.ended_at), v_until)
  FROM numbered n GROUP BY n.nr
  ON CONFLICT (guild_id, stream_id) DO UPDATE SET started_at = LEAST(r.started_at, EXCLUDED.started_at);

  INSERT INTO public.discord_analytics_days AS d (guild_id, day, read_seconds, live_read_seconds)
  SELECT p_guild_id, b.day, extract(epoch FROM b.ends - b.starts)::integer, COALESCE((
    SELECT extract(epoch FROM sum(LEAST(r.ended_at, b.ends) - GREATEST(r.started_at, b.starts)))::integer
    FROM public.discord_analytics_streams r
    WHERE r.guild_id = p_guild_id AND r.started_at < b.ends AND r.ended_at > b.starts), 0)
  FROM (
    SELECT g.day::date AS day, GREATEST(g.day::date::timestamp AT TIME ZONE v_zone, v_from) AS starts,
      LEAST((g.day::date + 1)::timestamp AT TIME ZONE v_zone, v_until) AS ends
    FROM generate_series((v_from AT TIME ZONE v_zone)::date, (v_until AT TIME ZONE v_zone)::date, interval '1 day') AS g(day)) b
  WHERE b.starts < b.ends
  ON CONFLICT (guild_id, day) DO UPDATE SET read_seconds = EXCLUDED.read_seconds, live_read_seconds = EXCLUDED.live_read_seconds;
END;
$$;
REVOKE ALL ON FUNCTION public.open_discord_history(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_discord_history(text) TO service_role;

-- Adds everything that was read in one channel, at once, under the channel it
-- counts for. False when that channel was saved before. p_quarters is a list of
--   {"at": the start of a quarter of an hour, "messages", "reactions", "replies",
--    "files", "thread_messages", "emoji": [{"emoji", "times"}]}
CREATE FUNCTION public.add_discord_history(p_guild_id text, p_channel_id text, p_under_id text, p_quarters jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone text;
BEGIN
  UPDATE public.discord_analytics_history h SET done_channels = h.done_channels || p_channel_id
  FROM public.discord_server_settings x
  WHERE h.guild_id = p_guild_id AND h.finished_at IS NULL AND NOT p_channel_id = ANY (h.done_channels) AND x.guild_id = h.guild_id
  RETURNING x.analytics_time_zone INTO v_zone;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.discord_analytics_hours AS h (guild_id, hour_at, messages)
  SELECT p_guild_id, date_trunc('hour', q.at, 'UTC'), sum(q.messages)
  FROM jsonb_to_recordset(p_quarters) AS q(at timestamptz, messages integer)
  GROUP BY 2 ORDER BY 2
  ON CONFLICT (guild_id, hour_at) DO UPDATE SET messages = h.messages + EXCLUDED.messages;

  -- Its middle says whether a quarter was during a stream.
  INSERT INTO public.discord_analytics_days AS d (guild_id, day, messages, reactions, replies, files, thread_messages, live_messages)
  SELECT p_guild_id, (q.at AT TIME ZONE v_zone)::date, sum(q.messages), sum(q.reactions), sum(q.replies), sum(q.files), sum(q.thread_messages),
    COALESCE(sum(q.messages) FILTER (WHERE EXISTS (
      SELECT 1 FROM public.discord_analytics_streams r
      WHERE r.guild_id = p_guild_id AND q.at + interval '450 seconds' BETWEEN r.started_at AND r.ended_at)), 0)
  FROM jsonb_to_recordset(p_quarters)
    AS q(at timestamptz, messages integer, reactions integer, replies integer, files integer, thread_messages integer)
  GROUP BY 2 ORDER BY 2
  ON CONFLICT (guild_id, day) DO UPDATE SET
    messages = d.messages + EXCLUDED.messages,
    reactions = d.reactions + EXCLUDED.reactions,
    replies = d.replies + EXCLUDED.replies,
    files = d.files + EXCLUDED.files,
    thread_messages = d.thread_messages + EXCLUDED.thread_messages,
    live_messages = d.live_messages + EXCLUDED.live_messages;

  UPDATE public.discord_analytics_streams r SET messages = r.messages + s.messages
  FROM (
    SELECT o.stream_id, sum(q.messages) AS messages
    FROM jsonb_to_recordset(p_quarters) AS q(at timestamptz, messages integer)
    JOIN public.discord_analytics_streams o ON o.guild_id = p_guild_id AND q.at + interval '450 seconds' BETWEEN o.started_at AND o.ended_at
    GROUP BY o.stream_id) s
  WHERE r.guild_id = p_guild_id AND r.stream_id = s.stream_id;

  INSERT INTO public.discord_analytics_channel_days AS k (guild_id, day, channel_id, messages, reactions)
  SELECT p_guild_id, (q.at AT TIME ZONE v_zone)::date, p_under_id, sum(q.messages), sum(q.reactions)
  FROM jsonb_to_recordset(p_quarters) AS q(at timestamptz, messages integer, reactions integer)
  GROUP BY 2 ORDER BY 2
  ON CONFLICT (guild_id, day, channel_id) DO UPDATE SET messages = k.messages + EXCLUDED.messages, reactions = k.reactions + EXCLUDED.reactions;

  INSERT INTO public.discord_analytics_emoji_days AS e (guild_id, day, emoji, times)
  SELECT p_guild_id, (q.at AT TIME ZONE v_zone)::date, j.emoji, sum(j.times)
  FROM jsonb_to_recordset(p_quarters) AS q(at timestamptz, emoji jsonb)
  CROSS JOIN LATERAL jsonb_to_recordset(q.emoji) AS j(emoji text, times integer)
  GROUP BY 2, 3 ORDER BY 2, 3
  ON CONFLICT (guild_id, day, emoji) DO UPDATE SET times = e.times + EXCLUDED.times;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.add_discord_history(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_discord_history(text, text, text, jsonb) TO service_role;

-- The same as before, and how much of each hour of the week was read back.
DROP FUNCTION public.discord_analytics_week(text, date, date, text);
CREATE FUNCTION public.discord_analytics_week(p_guild_id text, p_from date, p_to date, p_time_zone text)
RETURNS TABLE (weekday integer, hour integer, messages bigint, voice_seconds bigint, counted_seconds bigint, read_seconds bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT extract(isodow FROM h.hour_at AT TIME ZONE p_time_zone)::integer, extract(hour FROM h.hour_at AT TIME ZONE p_time_zone)::integer,
    sum(h.messages), sum(h.voice_seconds), sum(h.counted_seconds), sum(h.read_seconds)
  FROM public.discord_analytics_hours h
  WHERE h.guild_id = p_guild_id
    AND h.hour_at >= (p_from::timestamp AT TIME ZONE p_time_zone)
    AND h.hour_at < ((p_to + 1)::timestamp AT TIME ZONE p_time_zone)
  GROUP BY 1, 2
  ORDER BY 1, 2;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_week(text, date, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_week(text, date, date, text) TO service_role;
