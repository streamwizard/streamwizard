-- An account's own clips, newest first: the default view of the clip list.
-- Alone in its file because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS clips_user_id_created_at_twitch_idx
  ON public.clips (user_id, created_at_twitch DESC, id DESC);
