-- SW-533: only the server writes clips, and the showcase shows a channel's own
-- clips.
--
-- Clip rows come from rest-api (the clip sync and the live viewer-count
-- poller), which upserts with the service role. No app path writes them with a
-- user's session, so anon and authenticated keep no write policy or grant.
-- Reads stay as 20261216200000_clips_owner_only.sql left them.

DROP POLICY IF EXISTS "Enable insert for users based on user_id" ON "public"."clips";
DROP POLICY IF EXISTS "Users can update own clips" ON "public"."clips";
DROP POLICY IF EXISTS "Enable delete for users based on user_id" ON "public"."clips";

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE "public"."clips" FROM "anon", "authenticated";

-- ---------------------------------------------------------------------------
-- Landing page showcase. Body as in 20261216200000_clips_owner_only.sql, plus:
-- the clip belongs to the account that has its channel connected, and its
-- links and thumbnail are on Twitch. The thumbnail hosts match
-- ALLOWED_THUMBNAIL_HOSTS in web-streamwizard's showcase-clips.ts. Still
-- security invoker, service_role only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."get_showcase_clips"(
  "p_limit" integer DEFAULT 8,
  "p_per_broadcaster" integer DEFAULT 2
) RETURNS TABLE(
  "twitch_clip_id" "text",
  "title" "text",
  "creator_name" "text",
  "broadcaster_name" "text",
  "view_count" integer,
  "duration" numeric,
  "thumbnail_url" "text",
  "url" "text",
  "embed_url" "text",
  "created_at_twitch" timestamp with time zone,
  "game_id" "text"
)
LANGUAGE "sql" STABLE
SET "search_path" = ''
AS $$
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
      pg_catalog.row_number() OVER (
        PARTITION BY c.broadcaster_id
        ORDER BY c.view_count DESC, c.created_at_twitch DESC
      ) AS rn
    FROM public.clips c
    WHERE c.thumbnail_url IS NOT NULL
      AND c.view_count >= 5
      AND pg_catalog.length(pg_catalog.btrim(c.title)) BETWEEN 4 AND 80
      AND EXISTS (
        SELECT 1 FROM public.integrations_twitch it
        WHERE it.user_id = c.user_id AND it.twitch_user_id = c.broadcaster_id
      )
      AND c.url ~ '^https://(www\.|clips\.)?twitch\.tv/'
      AND (c.embed_url IS NULL OR c.embed_url ~ '^https://clips\.twitch\.tv/embed\?')
      AND c.thumbnail_url ~ '^https://(static-cdn\.jtvnw\.net|vod-secure\.twitch\.tv|clips-media-assets2\.twitch\.tv)/'
  ) ranked
  WHERE rn <= GREATEST(1, LEAST(p_per_broadcaster, 5))
  ORDER BY view_count DESC
  LIMIT GREATEST(1, LEAST(p_limit, 24));
$$;

ALTER FUNCTION "public"."get_showcase_clips"(integer, integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."get_showcase_clips"(integer, integer) FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."get_showcase_clips"(integer, integer) TO "service_role";
