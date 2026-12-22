-- Clips are no longer world-readable.
--
-- "Anyone can view clips" let anon and every signed-in user read every column
-- of every synced clip, including the owner's account id. A clip row is now
-- readable only by the account that synced it. The places that show clips
-- from other channels go through functions that return only the columns they
-- need:
--   * get_showcase_clips: the public landing page, no account ids. The web
--     app calls it server-side with the service role (the result is cached
--     for an hour), so anon and signed-in users can no longer call it.
--   * get_all_clips_with_folders / get_clips_by_folder: the dashboard clip
--     browser, signed-in only. user_id comes back only on the caller's own
--     clips (NULL otherwise), and folders are only the caller's own.
--   * is_synced_clip: lets the folder-entry policy check that a clip exists
--     without the caller being able to read it.
-- The other three are SECURITY DEFINER with search_path = '', callable by
-- signed-in users only, and are in the allowlist of
-- supabase/tests/database/security_definer_exposure.test.sql.

DROP POLICY IF EXISTS "Anyone can view clips" ON "public"."clips";
DROP POLICY IF EXISTS "Users can view own clips" ON "public"."clips";
CREATE POLICY "Users can view own clips" ON "public"."clips"
    FOR SELECT TO "authenticated"
    USING ((( SELECT auth.uid()) = user_id));

-- ---------------------------------------------------------------------------
-- Folder entries may point at another channel's clip (the dashboard lets a
-- streamer file any synced clip), so the existence check can't rely on the
-- caller seeing the row any more.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_synced_clip(p_twitch_clip_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT EXISTS (SELECT 1 FROM public.clips c WHERE c.twitch_clip_id = p_twitch_clip_id);
$$;

ALTER FUNCTION public.is_synced_clip(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_synced_clip(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_synced_clip(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Users can add clips to their own folders" ON "public"."clip_folder_junction";
CREATE POLICY "Users can add clips to their own folders" ON "public"."clip_folder_junction"
    FOR INSERT TO "authenticated"
    WITH CHECK (
        ((( SELECT auth.uid()) = user_id)
        AND public.is_synced_clip(clip_folder_junction.clip_id)
        AND (EXISTS ( SELECT 1 FROM public.clip_folders WHERE ((clip_folders.id = clip_folder_junction.folder_id) AND (clip_folders.user_id = ( SELECT auth.uid()))))))
    );

-- ---------------------------------------------------------------------------
-- Dashboard clip browser. Same signatures and columns as
-- 20260614000000_clip_ids_to_uuid.sql, so callers and generated types don't
-- change; now definer, with the owner's id and folders limited to the caller.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."get_all_clips_with_folders"() RETURNS TABLE("id" uuid, "title" "text", "twitch_clip_id" "text", "creator_name" "text", "game_name" "text", "url" "text", "thumbnail_url" "text", "created_at" timestamp with time zone, "view_count" integer, "duration" numeric, "broadcaster_name" "text", "created_at_twitch" timestamp with time zone, "user_id" "uuid", "embed_url" "text", "broadcaster_id" "text", "creator_id" "text", "video_id" "text", "game_id" "text", "language" "text", "vod_offset" integer, "is_featured" boolean, "folders" "jsonb")
    LANGUAGE "plpgsql"
    STABLE
    SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
    v_uid uuid := auth.uid();
BEGIN
    RETURN QUERY
    SELECT
        c.id,
        c.title,
        c.twitch_clip_id,
        c.creator_name,
        c.game_name,
        c.url,
        c.thumbnail_url,
        c.created_at,
        c.view_count,
        c.duration,
        c.broadcaster_name,
        c.created_at_twitch,
        CASE WHEN c.user_id = v_uid THEN c.user_id END,
        c.embed_url,
        c.broadcaster_id,
        c.creator_id,
        c.video_id,
        c.game_id,
        c.language,
        c.vod_offset,
        c.is_featured,
        COALESCE(
            pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                'id', cf.id,
                'name', cf.name,
                'href', cf.href
            )) FILTER (WHERE cf.id IS NOT NULL),
            '[]'::jsonb
        ) AS folders
    FROM
        public.clips c
    LEFT JOIN
        public.clip_folder_junction cfj ON c.twitch_clip_id = cfj.clip_id AND cfj.user_id = v_uid
    LEFT JOIN
        public.clip_folders cf ON cfj.folder_id = cf.id AND cf.user_id = v_uid
    GROUP BY
        c.id;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."get_clips_by_folder"("folder_href" "text") RETURNS TABLE("id" uuid, "title" "text", "twitch_clip_id" "text", "creator_name" "text", "game_name" "text", "url" "text", "thumbnail_url" "text", "created_at" timestamp with time zone, "view_count" integer, "duration" numeric, "broadcaster_name" "text", "created_at_twitch" timestamp with time zone, "user_id" "uuid", "embed_url" "text", "broadcaster_id" "text", "creator_id" "text", "video_id" "text", "game_id" "text", "language" "text", "vod_offset" integer, "is_featured" boolean, "folders" "jsonb")
    LANGUAGE "plpgsql"
    STABLE
    SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
    v_uid uuid := auth.uid();
BEGIN
    RETURN QUERY
    SELECT
        c.id,
        c.title,
        c.twitch_clip_id,
        c.creator_name,
        c.game_name,
        c.url,
        c.thumbnail_url,
        c.created_at,
        c.view_count,
        c.duration,
        c.broadcaster_name,
        c.created_at_twitch,
        CASE WHEN c.user_id = v_uid THEN c.user_id END,
        c.embed_url,
        c.broadcaster_id,
        c.creator_id,
        c.video_id,
        c.game_id,
        c.language,
        c.vod_offset,
        c.is_featured,
        pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object('id', cf.id, 'name', cf.name, 'href', cf.href)) AS folders
    FROM
        public.clips c
    JOIN
        public.clip_folder_junction cfj ON c.twitch_clip_id = cfj.clip_id AND cfj.user_id = v_uid
    JOIN
        public.clip_folders cf ON cfj.folder_id = cf.id AND cf.user_id = v_uid
    WHERE
        c.twitch_clip_id IN (
            SELECT
                cfj_sub.clip_id
            FROM
                public.clip_folder_junction cfj_sub
            JOIN
                public.clip_folders cf_sub ON cfj_sub.folder_id = cf_sub.id
            WHERE
                cf_sub.href = folder_href
                AND cf_sub.user_id = v_uid
                AND cfj_sub.user_id = v_uid
        )
    GROUP BY
        c.id;
END;
$$;

ALTER FUNCTION "public"."get_all_clips_with_folders"() OWNER TO "postgres";
ALTER FUNCTION "public"."get_clips_by_folder"("folder_href" "text") OWNER TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_all_clips_with_folders"() FROM PUBLIC, "anon";
REVOKE ALL ON FUNCTION "public"."get_clips_by_folder"("folder_href" "text") FROM PUBLIC, "anon";
GRANT EXECUTE ON FUNCTION "public"."get_all_clips_with_folders"() TO "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."get_clips_by_folder"("folder_href" "text") TO "authenticated", "service_role";

-- ---------------------------------------------------------------------------
-- Landing page showcase. Body as in 20260822120000_showcase_clips_game_id.sql,
-- with an empty search_path; still security invoker, now service_role only.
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
  ) ranked
  WHERE rn <= GREATEST(1, LEAST(p_per_broadcaster, 5))
  ORDER BY view_count DESC
  LIMIT GREATEST(1, LEAST(p_limit, 24));
$$;

ALTER FUNCTION "public"."get_showcase_clips"(integer, integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."get_showcase_clips"(integer, integer) FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."get_showcase_clips"(integer, integer) TO "service_role";
