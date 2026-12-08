-- SW-533: clips are written only by the server-side clip sync (service role),
-- and the public showcase reads them through the server, not the anon key.

-- Writes: rest-api's clip sync and viewer poller upsert with the service role.
-- No user client writes clips, so users get no write policies or grants.
DROP POLICY IF EXISTS "Enable insert for users based on user_id" ON public.clips;
DROP POLICY IF EXISTS "Users can update own clips" ON public.clips;
DROP POLICY IF EXISTS "Enable delete for users based on user_id" ON public.clips;

-- Reads: signed-in users only (dashboard, overlay preview, clip download).
DROP POLICY IF EXISTS "Anyone can view clips" ON public.clips;
CREATE POLICY "Signed-in users can view clips" ON public.clips
  FOR SELECT TO authenticated USING (true);

REVOKE ALL ON public.clips FROM anon, authenticated;
GRANT SELECT ON public.clips TO authenticated;

-- Showcase: called by web-streamwizard's server with the service role. Only
-- clips the sync stored for the channel's own account, with Twitch links.
CREATE OR REPLACE FUNCTION public.get_showcase_clips(p_limit integer DEFAULT 8, p_per_broadcaster integer DEFAULT 2)
 RETURNS TABLE(twitch_clip_id text, title text, creator_name text, broadcaster_name text, view_count integer, duration numeric, thumbnail_url text, url text, embed_url text, created_at_twitch timestamp with time zone, game_id text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT twitch_clip_id, title, creator_name, broadcaster_name, view_count, duration, thumbnail_url, url, embed_url, created_at_twitch, game_id
  FROM (
    SELECT
      c.twitch_clip_id,
      c.title,
      c.creator_name,
      c.broadcaster_name,
      c.view_count,
      c.duration,
      c.thumbnail_url,
      c.url,
      c.embed_url,
      c.created_at_twitch,
      c.game_id,
      row_number() OVER (
        PARTITION BY c.broadcaster_id
        ORDER BY c.view_count DESC, c.created_at_twitch DESC
      ) AS rn
    FROM public.clips c
    WHERE c.thumbnail_url IS NOT NULL
      AND c.view_count >= 5
      AND length(btrim(c.title)) BETWEEN 4 AND 80
      AND EXISTS (
        SELECT 1 FROM public.integrations_twitch it
        WHERE it.user_id = c.user_id AND it.twitch_user_id = c.broadcaster_id
      )
      AND c.url ~ '^https://(www\.|clips\.)?twitch\.tv/'
      AND (c.embed_url IS NULL OR c.embed_url ~ '^https://clips\.twitch\.tv/embed\?')
      AND c.thumbnail_url ~ '^https://(static-cdn\.jtvnw\.net|vod-secure\.twitch\.tv|clips-media-assets2\.twitch\.tv)/'
  ) ranked
  WHERE rn <= greatest(1, least(p_per_broadcaster, 5))
  ORDER BY view_count DESC
  LIMIT greatest(1, least(p_limit, 24));
$function$;

REVOKE ALL ON FUNCTION public.get_showcase_clips(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_showcase_clips(integer, integer) TO service_role;

-- The older clip RPCs read the clips table as the caller; anon has no use for them.
REVOKE EXECUTE ON FUNCTION public.get_stream_data(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_all_clips_with_folders() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_clips_by_folder(text) FROM PUBLIC, anon;
