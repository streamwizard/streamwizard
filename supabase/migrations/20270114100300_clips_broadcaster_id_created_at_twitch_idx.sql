-- A channel's clips, newest first: the clip list and the recent-clips strip
-- read them in this order. Alone in its file because CONCURRENTLY cannot run
-- with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS clips_broadcaster_id_created_at_twitch_idx
  ON public.clips (broadcaster_id, created_at_twitch DESC, id DESC);
