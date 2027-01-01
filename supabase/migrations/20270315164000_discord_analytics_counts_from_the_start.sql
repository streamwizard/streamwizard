-- The numbers of a Discord server count from the moment the streamer turns them
-- on. Nothing from before that is read anymore, and what was read goes.
--
-- The old code and its columns go in the same release: production never had them.

SET lock_timeout = '10s';

-- The last day something was read back is the day the counting started. Its
-- messages from before and after the start are one number that can't be split,
-- so that day goes too, and the numbers start on the first whole day. The hours
-- can be split: one in which nothing was read back stays.
DELETE FROM public.discord_analytics_channel_days k
USING (SELECT d.guild_id, max(d.day) AS day FROM public.discord_analytics_days d WHERE d.read_seconds > 0 GROUP BY d.guild_id) l
WHERE k.guild_id = l.guild_id AND k.day <= l.day;
DELETE FROM public.discord_analytics_emoji_days e
USING (SELECT d.guild_id, max(d.day) AS day FROM public.discord_analytics_days d WHERE d.read_seconds > 0 GROUP BY d.guild_id) l
WHERE e.guild_id = l.guild_id AND e.day <= l.day;
-- Also a stream that was going on at the start: its messages are one number too.
DELETE FROM public.discord_analytics_streams r
USING public.discord_analytics_history h
WHERE r.guild_id = h.guild_id AND r.started_at < h.until_at;
DELETE FROM public.discord_analytics_hours WHERE read_seconds > 0;
DELETE FROM public.discord_analytics_days WHERE read_seconds > 0;

DROP FUNCTION public.add_discord_history(text, text, text, jsonb);
DROP FUNCTION public.open_discord_history(text);
DROP TABLE public.discord_analytics_history;

-- The same as in 20270307100000 again.
DROP FUNCTION public.discord_analytics_week(text, date, date, text);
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

ALTER TABLE public.discord_analytics_hours DROP COLUMN read_seconds;
ALTER TABLE public.discord_analytics_days DROP COLUMN read_seconds, DROP COLUMN live_read_seconds;

RESET lock_timeout;
