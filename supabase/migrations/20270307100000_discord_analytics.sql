-- How busy a streamer's Discord server is: messages, reactions, time in voice
-- channels and new members, per hour, per day, per channel and per stream.
--
-- Only totals. No table here has the id of a member, and none of them can tell
-- who wrote or talked. The bot adds everything up in memory and hands it over
-- once a minute (add_discord_activity). It is off until the streamer switches
-- it on.
--
-- Service role only, all of it: the bot writes, and the dashboard reads after
-- checking whose server it is.

SET lock_timeout = '10s';
ALTER TABLE public.discord_server_settings
  ADD COLUMN IF NOT EXISTS analytics_enabled boolean NOT NULL DEFAULT false,
  -- Whose midnight a day ends at, and what "Friday 20:00" means.
  ADD COLUMN IF NOT EXISTS analytics_time_zone text NOT NULL DEFAULT 'UTC'
    CONSTRAINT discord_server_settings_analytics_time_zone_check CHECK (
      char_length(analytics_time_zone) <= 64 AND (timestamptz '2000-01-01 00:00:00+00' AT TIME ZONE analytics_time_zone) IS NOT NULL);
RESET lock_timeout;

-- A channel the streamer chose about. Without a row the bot decides: what every
-- member can see counts, a private channel doesn't.
CREATE TABLE public.discord_analytics_channels (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  counted boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, channel_id)
);
CREATE OR REPLACE TRIGGER discord_analytics_channels_updated_at
  BEFORE UPDATE ON public.discord_analytics_channels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- For the busiest hours of the week. In UTC: the time zone can change, and is
-- only looked at when somebody reads it.
CREATE TABLE public.discord_analytics_hours (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  hour_at timestamptz NOT NULL,
  messages integer NOT NULL DEFAULT 0,
  voice_seconds integer NOT NULL DEFAULT 0,
  -- How long the bot was counting. An hour in which it was off isn't a quiet one.
  counted_seconds integer NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, hour_at)
);
CREATE INDEX discord_analytics_hours_hour_at_idx ON public.discord_analytics_hours (hour_at);

-- A day of the server, in the time zone it had then.
CREATE TABLE public.discord_analytics_days (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  day date NOT NULL,
  messages integer NOT NULL DEFAULT 0,
  reactions integer NOT NULL DEFAULT 0,
  voice_seconds integer NOT NULL DEFAULT 0,
  joins integer NOT NULL DEFAULT 0,
  leaves integer NOT NULL DEFAULT 0,
  -- How many members there were at the end of it.
  members integer,
  counted_seconds integer NOT NULL DEFAULT 0,
  -- The part of the day the streamer was live, and what happened in it.
  live_seconds integer NOT NULL DEFAULT 0,
  live_messages integer NOT NULL DEFAULT 0,
  live_voice_seconds integer NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, day)
);
CREATE INDEX discord_analytics_days_day_idx ON public.discord_analytics_days (day);

CREATE TABLE public.discord_analytics_channel_days (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  day date NOT NULL,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  messages integer NOT NULL DEFAULT 0,
  reactions integer NOT NULL DEFAULT 0,
  voice_seconds integer NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, day, channel_id)
);
CREATE INDEX discord_analytics_channel_days_day_idx ON public.discord_analytics_channel_days (day);

-- What happened in the server during a stream. One that dropped and came back
-- within half an hour stays the same row, under the id of its first part.
CREATE TABLE public.discord_analytics_streams (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  stream_id text NOT NULL CHECK (char_length(stream_id) BETWEEN 1 AND 64),
  title text CHECK (char_length(title) <= 300),
  -- From when to when we counted: later than the stream itself when counting was switched on during it.
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  messages integer NOT NULL DEFAULT 0,
  voice_seconds integer NOT NULL DEFAULT 0,
  joins integer NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, stream_id)
);
CREATE INDEX discord_analytics_streams_guild_ended_idx ON public.discord_analytics_streams (guild_id, ended_at);
CREATE INDEX discord_analytics_streams_ended_at_idx ON public.discord_analytics_streams (ended_at);

-- What was handed over already, so a minute that is sent twice counts once.
CREATE TABLE public.discord_analytics_batches (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX discord_analytics_batches_created_at_idx ON public.discord_analytics_batches (created_at);

ALTER TABLE public.discord_analytics_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_analytics_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_analytics_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_analytics_channel_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_analytics_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_analytics_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_analytics_channels, public.discord_analytics_hours, public.discord_analytics_days,
  public.discord_analytics_channel_days, public.discord_analytics_streams, public.discord_analytics_batches
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_analytics_channels, public.discord_analytics_hours, public.discord_analytics_days,
  public.discord_analytics_channel_days, public.discord_analytics_streams, public.discord_analytics_batches
  TO service_role;

-- Adds what the bot counted since the last time, for every server at once.
-- p_servers is a list of
--   {"guild_id", "seconds", "members", "joins", "leaves",
--    "channels": [{"id", "messages", "reactions", "voice_seconds"}]}
-- where seconds is how long was counted, also when nothing happened. p_at is
-- when it was counted: a minute that arrives late lands where it belongs.
--
-- False when this batch was saved before. A server that no longer has this on
-- is left out.
CREATE FUNCTION public.add_discord_activity(p_batch_id uuid, p_at timestamptz, p_servers jsonb)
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
BEGIN
  INSERT INTO public.discord_analytics_batches (id) VALUES (p_batch_id) ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Always in the same order, so two bots wait for each other instead of getting stuck.
  FOR v_server IN
    SELECT s.guild_id, s.user_id, x.analytics_time_zone AS zone, c.seconds, c.members, c.joins, c.leaves,
      COALESCE(c.channels, '[]') AS channels
    FROM jsonb_to_recordset(p_servers)
      AS c(guild_id text, seconds integer, members integer, joins integer, leaves integer, channels jsonb)
    JOIN public.active_discord_servers('analytics') s ON s.guild_id = c.guild_id
    JOIN public.discord_server_settings x ON x.guild_id = s.guild_id
    ORDER BY s.guild_id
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

    INSERT INTO public.discord_analytics_days AS d
      (guild_id, day, messages, reactions, voice_seconds, joins, leaves, members, counted_seconds,
       live_seconds, live_messages, live_voice_seconds)
    VALUES (v_server.guild_id, v_day, v_total.messages, v_total.reactions, v_total.voice_seconds,
      COALESCE(v_server.joins, 0), COALESCE(v_server.leaves, 0), v_server.members, v_server.seconds,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_server.seconds END,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_total.messages END,
      CASE WHEN v_live.stream_id IS NULL THEN 0 ELSE v_total.voice_seconds END)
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
      live_voice_seconds = d.live_voice_seconds + EXCLUDED.live_voice_seconds;

    INSERT INTO public.discord_analytics_channel_days AS k (guild_id, day, channel_id, messages, reactions, voice_seconds)
    SELECT v_server.guild_id, v_day, c.id, COALESCE(sum(c.messages), 0), COALESCE(sum(c.reactions), 0), COALESCE(sum(c.voice_seconds), 0)
    FROM jsonb_to_recordset(v_server.channels) AS c(id text, messages integer, reactions integer, voice_seconds integer)
    GROUP BY c.id
    ORDER BY c.id
    ON CONFLICT (guild_id, day, channel_id) DO UPDATE SET
      messages = k.messages + EXCLUDED.messages,
      reactions = k.reactions + EXCLUDED.reactions,
      voice_seconds = k.voice_seconds + EXCLUDED.voice_seconds;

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
REVOKE ALL ON FUNCTION public.add_discord_activity(uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_discord_activity(uuid, timestamptz, jsonb) TO service_role;

-- The channels of a server from p_from up to and including p_to, the one with
-- most messages first, with what they had from p_before up to p_from.
CREATE FUNCTION public.discord_analytics_top_channels(p_guild_id text, p_before date, p_from date, p_to date)
RETURNS TABLE (channel_id text, messages bigint, reactions bigint, voice_seconds bigint, messages_before bigint, voice_seconds_before bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT k.channel_id,
    COALESCE(sum(k.messages) FILTER (WHERE k.day >= p_from), 0),
    COALESCE(sum(k.reactions) FILTER (WHERE k.day >= p_from), 0),
    COALESCE(sum(k.voice_seconds) FILTER (WHERE k.day >= p_from), 0),
    COALESCE(sum(k.messages) FILTER (WHERE k.day < p_from), 0),
    COALESCE(sum(k.voice_seconds) FILTER (WHERE k.day < p_from), 0)
  FROM public.discord_analytics_channel_days k
  WHERE k.guild_id = p_guild_id AND k.day BETWEEN p_before AND p_to
  GROUP BY k.channel_id
  HAVING bool_or(k.day >= p_from)
  ORDER BY 2 DESC, 4 DESC, 1;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_top_channels(text, date, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_top_channels(text, date, date, date) TO service_role;

-- What happens in each hour of the week, from p_from up to and including p_to
-- in the time zone of the server. weekday is 1 for Monday to 7 for Sunday, and
-- counted_seconds says how long was counted in that hour of the week.
CREATE FUNCTION public.discord_analytics_week(p_guild_id text, p_from date, p_to date, p_time_zone text)
RETURNS TABLE (weekday integer, hour integer, messages bigint, voice_seconds bigint, counted_seconds bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT extract(isodow FROM h.hour_at AT TIME ZONE p_time_zone)::integer, extract(hour FROM h.hour_at AT TIME ZONE p_time_zone)::integer,
    sum(h.messages), sum(h.voice_seconds), sum(h.counted_seconds)
  FROM public.discord_analytics_hours h
  WHERE h.guild_id = p_guild_id
    AND h.hour_at >= (p_from::timestamp AT TIME ZONE p_time_zone)
    AND h.hour_at < ((p_to + 1)::timestamp AT TIME ZONE p_time_zone)
  GROUP BY 1, 2
  ORDER BY 1, 2;
$$;
REVOKE ALL ON FUNCTION public.discord_analytics_week(text, date, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_analytics_week(text, date, date, text) TO service_role;

-- Hours stay 90 days, everything else 24 months. At most p_batch rows per table
-- at a time, the oldest first.
CREATE FUNCTION public.purge_discord_analytics(p_batch integer DEFAULT 20000)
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
  DELETE FROM public.discord_analytics_batches WHERE id IN (
    SELECT o.id FROM public.discord_analytics_batches o
    WHERE o.created_at < now() - interval '2 days' ORDER BY o.created_at LIMIT p_batch);
END;
$$;
REVOKE ALL ON FUNCTION public.purge_discord_analytics(integer) FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('purge-discord-analytics', '37 * * * *', $$ SELECT public.purge_discord_analytics(); $$);
