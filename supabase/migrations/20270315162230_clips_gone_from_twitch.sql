-- A clip that was deleted on Twitch stayed in StreamWizard: the clip sync only
-- adds and updates. The sync now asks Twitch for the clips it didn't see, and
-- marks the ones that Twitch doesn't have any more. The row stays, with its
-- place in people's folders, and the mark goes when Twitch gives the clip again.
--
-- The functions that offer clips leave marked ones out. Their bodies are the
-- newest ones with that condition added; who may call them doesn't change. The
-- apps of the release before this one don't know the columns and go on as they
-- were: they never mark a clip, and every insert gets the defaults.
--
-- No index: the sync reads one account's clips through clips_user_id_idx and
-- then sorts them, and an index on the time would make every upsert of the sync
-- write to it.

SET lock_timeout = '10s';

ALTER TABLE public.clips
  ADD COLUMN IF NOT EXISTS gone_from_twitch boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS twitch_checked_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN public.clips.gone_from_twitch IS
  'Twitch answered a lookup of this clip without it, so it was deleted there. Not offered anywhere; false again once Twitch gives it.';
COMMENT ON COLUMN public.clips.twitch_checked_at IS
  'When Twitch last gave this clip, or answered without it. The clip sync looks up the longest unchecked ones first.';

-- The clips widget, with folders as its source.
CREATE OR REPLACE FUNCTION public.clips_in_folders(p_user_id uuid, p_folder_ids uuid[])
 RETURNS SETOF public.clips
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT c.*
    FROM public.clips c
   WHERE c.twitch_clip_id IN (
     SELECT j.clip_id
       FROM public.clip_folder_junction j
      WHERE j.user_id = p_user_id
        AND j.folder_id = ANY (p_folder_ids)
   )
     AND NOT c.gone_from_twitch;
$function$;

-- A folder on the clips page.
CREATE OR REPLACE FUNCTION public.get_clips_by_folder(folder_href text)
 RETURNS TABLE(id uuid, title text, twitch_clip_id text, creator_name text, game_name text, url text, thumbnail_url text, created_at timestamp with time zone, view_count integer, duration numeric, broadcaster_name text, created_at_twitch timestamp with time zone, user_id uuid, embed_url text, broadcaster_id text, creator_id text, video_id text, game_id text, language text, vod_offset integer, is_featured boolean, folders jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
        AND NOT c.gone_from_twitch
    GROUP BY
        c.id;
END;
$function$;

-- The clips page, and the newest clips of a channel.
CREATE OR REPLACE FUNCTION public.get_clips_with_folders(p_broadcaster_id text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, title text, twitch_clip_id text, creator_name text, game_name text, url text, thumbnail_url text, created_at timestamp with time zone, view_count integer, duration numeric, broadcaster_name text, created_at_twitch timestamp with time zone, user_id uuid, embed_url text, broadcaster_id text, creator_id text, video_id text, game_id text, language text, vod_offset integer, is_featured boolean, folders jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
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
              AND NOT s.gone_from_twitch
            ORDER BY s.created_at_twitch DESC, s.id DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT s.*
            FROM public.clips s
            WHERE p_broadcaster_id IS NULL
              AND s.user_id = v_uid
              AND NOT s.gone_from_twitch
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

-- The clips on our public pages.
CREATE OR REPLACE FUNCTION public.get_showcase_clips(p_limit integer DEFAULT 8, p_per_broadcaster integer DEFAULT 2)
 RETURNS TABLE(twitch_clip_id text, title text, creator_name text, broadcaster_name text, view_count integer, duration numeric, thumbnail_url text, url text, embed_url text, created_at_twitch timestamp with time zone, game_id text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select twitch_clip_id, title, creator_name, broadcaster_name, view_count, duration, thumbnail_url, url, embed_url, created_at_twitch, game_id
  from (
    select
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
      pg_catalog.row_number() over (
        partition by c.broadcaster_id
        order by c.view_count desc, c.created_at_twitch desc
      ) as rn
    from public.clips c
    where c.thumbnail_url is not null
      and not c.gone_from_twitch
      and c.view_count >= 5
      and pg_catalog.length(pg_catalog.btrim(c.title)) between 4 and 80
      and exists (
        select 1 from public.integrations_twitch it
        where it.user_id = c.user_id and it.twitch_user_id = c.broadcaster_id
      )
      and not exists (
        select 1 from public.user_preferences p
        where p.user_id = c.user_id and not p.show_clips_publicly
      )
      and c.url ~ '^https://(www\.|clips\.)?twitch\.tv/'
      and (c.embed_url is null or c.embed_url ~ '^https://clips\.twitch\.tv/embed\?')
      and c.thumbnail_url ~ '^https://(static-cdn\.jtvnw\.net|vod-secure\.twitch\.tv|clips-media-assets2\.twitch\.tv)/'
  ) ranked
  where rn <= greatest(1, least(p_per_broadcaster, 5))
  order by view_count desc
  limit greatest(1, least(p_limit, 24));
$function$;

-- The clips on the timeline of a VOD.
CREATE OR REPLACE FUNCTION public.get_stream_data(p_video_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_stream_id TEXT;
BEGIN
  -- Look up the stream_id from the vods table
  SELECT v.stream_id INTO v_stream_id
  FROM vods v
  WHERE v.video_id = p_video_id;

  RETURN jsonb_build_object(
    'stream_events', COALESCE(
      (
        SELECT jsonb_agg(to_jsonb(se) ORDER BY se.offset_seconds ASC)
        FROM stream_events se
        WHERE se.stream_id = v_stream_id
          AND v_stream_id IS NOT NULL
      ),
      '[]'::jsonb
    ),
    'clips', COALESCE(
      (
        SELECT jsonb_agg(
          to_jsonb(c) || jsonb_build_object(
            'folder_ids', COALESCE(
              (
                SELECT jsonb_agg(cfj.folder_id ORDER BY cfj.folder_id)
                FROM clip_folder_junction cfj
                WHERE cfj.clip_id = c.twitch_clip_id
                  AND cfj.folder_id IS NOT NULL
              ),
              '[]'::jsonb
            )
          ) ORDER BY c.vod_offset ASC NULLS LAST
        )
        FROM clips c
        WHERE c.video_id = p_video_id
          AND NOT c.gone_from_twitch
      ),
      '[]'::jsonb
    )
  );
END;
$function$;

-- The clips widget in random order, also for folders.
CREATE OR REPLACE FUNCTION public.pick_random_overlay_clip(p_user_id uuid, p_broadcaster_id text, p_clip_twitch_ids text[], p_game_ids text[], p_creator_ids text[], p_is_featured_only boolean, p_min_view_count integer, p_start timestamp with time zone, p_end timestamp with time zone, p_exclude_twitch_ids text[])
 RETURNS SETOF public.clips
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN QUERY
  SELECT c.*
    FROM public.clips c
   WHERE NOT c.gone_from_twitch
     AND (p_user_id IS NULL OR c.user_id = p_user_id)
     AND (p_broadcaster_id IS NULL OR c.broadcaster_id = p_broadcaster_id)
     AND (p_clip_twitch_ids IS NULL OR c.twitch_clip_id = ANY (p_clip_twitch_ids))
     AND (array_length(p_game_ids, 1) IS NULL OR c.game_id = ANY (p_game_ids))
     AND (array_length(p_creator_ids, 1) IS NULL OR c.creator_id = ANY (p_creator_ids))
     AND (NOT coalesce(p_is_featured_only, false) OR c.is_featured)
     AND (coalesce(p_min_view_count, 0) = 0 OR coalesce(c.view_count, 0) >= p_min_view_count)
     AND (p_start IS NULL OR c.created_at_twitch >= p_start)
     AND (p_end IS NULL OR c.created_at_twitch <= p_end)
   -- Recently played clips come last instead of being left out, so a streamer
   -- with three clips still rotates. Among them the order of the list counts:
   -- the caller puts the clip that just played at the end.
   ORDER BY coalesce(array_position(p_exclude_twitch_ids, c.twitch_clip_id), 0), random()
   LIMIT 1;
END $function$;

-- How many clips a folder of the caller shows. Definer because a folder can hold
-- clips of other channels, whose rows are for their owner only; it returns
-- nothing but a number per folder of the caller.
CREATE OR REPLACE FUNCTION public.get_clip_folder_clip_counts()
 RETURNS TABLE(folder_id uuid, clip_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT f.id, count(c.id)
    FROM public.clip_folders f
    LEFT JOIN public.clip_folder_junction j ON j.folder_id = f.id AND j.user_id = f.user_id
    LEFT JOIN public.clips c ON c.twitch_clip_id = j.clip_id AND NOT c.gone_from_twitch
   WHERE f.user_id = (SELECT auth.uid())
   GROUP BY f.id;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_clip_folder_clip_counts() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_clip_folder_clip_counts() TO authenticated, service_role;

RESET lock_timeout;
