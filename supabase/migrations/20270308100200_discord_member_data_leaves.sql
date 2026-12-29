-- What we keep about members of a Discord server goes when they leave, also in
-- our own server and also when the bot was away. And our own server gets a
-- period: 13 months. Streamers' servers already had one, of 90 days.
-- docs/compliance-workflows.md (1.3) and the privacy policy name the same periods.

-- Everybody who isn't in p_member_ids has left. It takes the same tables as
-- delete_discord_member_activity(); only our own server has rows in the last two.
CREATE OR REPLACE FUNCTION public.forget_departed_discord_members(p_guild_id text, p_member_ids text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- The bot is a member too, so a list without anybody is never right.
  IF COALESCE(cardinality(p_member_ids), 0) = 0 THEN
    RAISE EXCEPTION 'the member list of a server is never empty' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.discord_daily_activity a
  WHERE a.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = a.user_id);
  DELETE FROM public.discord_voice_sessions v
  WHERE v.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = v.user_id);
  DELETE FROM public.discord_guild_members g
  WHERE g.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = g.user_id);
END;
$$;
REVOKE ALL ON FUNCTION public.forget_departed_discord_members(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forget_departed_discord_members(text, text[]) TO service_role;

-- The same as in 20270307110000, with the period of our own server.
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
  -- Streamers' servers. Our own isn't in discord_servers.
  DELETE FROM public.discord_daily_activity WHERE id IN (
    SELECT a.id FROM public.discord_servers s
    JOIN public.discord_daily_activity a ON a.guild_id = s.guild_id
    WHERE a.activity_date < (now() - interval '91 days')::date ORDER BY a.activity_date LIMIT p_batch);
  -- Our own server keeps them 13 months, so /recap still has all of last year in January.
  DELETE FROM public.discord_daily_activity WHERE id IN (
    SELECT a.id FROM public.discord_daily_activity a
    WHERE a.activity_date < (now() - interval '13 months')::date ORDER BY a.activity_date LIMIT p_batch);
  DELETE FROM public.discord_voice_sessions WHERE id IN (
    SELECT v.id FROM public.discord_voice_sessions v
    WHERE v.joined_at < now() - interval '13 months' ORDER BY v.joined_at LIMIT p_batch);
  DELETE FROM public.discord_analytics_batches WHERE id IN (
    SELECT o.id FROM public.discord_analytics_batches o
    WHERE o.created_at < now() - interval '2 days' ORDER BY o.created_at LIMIT p_batch);
END;
$$;
REVOKE ALL ON FUNCTION public.purge_discord_analytics(integer) FROM PUBLIC, anon, authenticated;
