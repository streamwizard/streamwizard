-- The clip browser reads one channel's clips, or the caller's own, per call.
--
-- get_clips_with_folders returns the same columns as
-- get_all_clips_with_folders, with the scope as an argument instead of a
-- filter on the result:
--   p_broadcaster_id  that channel's clips; NULL means the caller's own clips
--   p_limit           only the newest p_limit clips of that scope; NULL means
--                     all of them (the clip list filters, sorts and pages them)
-- So a call reads the rows of one channel or one account through an index,
-- and the caller's folders are collected once and joined on. The query is
-- planned on every call (plan_cache_mode), so the plan fits that call's scope
-- and limit instead of an average one.
--
-- As before: the function runs with the owner's rights because clip rows are
-- readable by their owner only; another channel's clips come back without the
-- owner's account id; `folders` holds only the caller's own folders.
--
-- get_all_clips_with_folders stays until the web app no longer calls it; a
-- later migration drops it.

CREATE OR REPLACE FUNCTION public.get_clips_with_folders(
    p_broadcaster_id text DEFAULT NULL,
    p_limit integer DEFAULT NULL
)
RETURNS TABLE(id uuid, title text, twitch_clip_id text, creator_name text, game_name text, url text, thumbnail_url text, created_at timestamp with time zone, view_count integer, duration numeric, broadcaster_name text, created_at_twitch timestamp with time zone, user_id uuid, embed_url text, broadcaster_id text, creator_id text, video_id text, game_id text, language text, vod_offset integer, is_featured boolean, folders jsonb)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $function$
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
        COALESCE(f.folders, '[]'::jsonb) AS folders
    FROM (
        -- Only one branch runs: the other one's first condition is false.
        (
            SELECT s.*
            FROM public.clips s
            WHERE p_broadcaster_id IS NOT NULL
              AND s.broadcaster_id = p_broadcaster_id
            ORDER BY s.created_at_twitch DESC, s.id DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT s.*
            FROM public.clips s
            WHERE p_broadcaster_id IS NULL
              AND s.user_id = v_uid
            ORDER BY s.created_at_twitch DESC, s.id DESC
            LIMIT p_limit
        )
    ) c
    LEFT JOIN (
        SELECT
            cfj.clip_id,
            pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                'id', cf.id,
                'name', cf.name,
                'href', cf.href
            )) AS folders
        FROM public.clip_folder_junction cfj
        JOIN public.clip_folders cf ON cfj.folder_id = cf.id AND cf.user_id = v_uid
        WHERE cfj.user_id = v_uid
        GROUP BY cfj.clip_id
    ) f ON f.clip_id = c.twitch_clip_id;
END;
$function$;

ALTER FUNCTION public.get_clips_with_folders(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_clips_with_folders(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_clips_with_folders(text, integer) TO authenticated, service_role;
