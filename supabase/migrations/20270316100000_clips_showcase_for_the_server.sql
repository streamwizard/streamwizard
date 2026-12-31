-- The four clip functions as the newest migrations have them.
--
-- 20261111120100_clips_belong_to_their_account.sql is numbered for production,
-- where it runs before the migrations of this release. A database that has
-- those already runs it after them, and gets back an earlier
-- get_showcase_clips. This migration ends both in the same place.
--
--   * get_showcase_clips: body from 20270224100300_clips_off_public_pages.sql,
--     security invoker, service_role only. The web app calls it on the server.
--   * is_synced_clip, get_all_clips_with_folders, get_clips_by_folder: as in
--     20261216200000_clips_owner_only.sql.
--
-- The policies and table grants of that file are the ones in use, so they
-- aren't repeated here.

create or replace function public.get_showcase_clips(
  p_limit integer default 8,
  p_per_broadcaster integer default 2
) returns table (
  twitch_clip_id text,
  title text,
  creator_name text,
  broadcaster_name text,
  view_count integer,
  duration numeric,
  thumbnail_url text,
  url text,
  embed_url text,
  created_at_twitch timestamp with time zone,
  game_id text
)
language sql stable
set search_path = ''
as $$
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
$$;

alter function public.get_showcase_clips(integer, integer) owner to postgres;
revoke all on function public.get_showcase_clips(integer, integer) from public, anon, authenticated;
grant execute on function public.get_showcase_clips(integer, integer) to service_role;

CREATE OR REPLACE FUNCTION public.is_synced_clip(p_twitch_clip_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT EXISTS (SELECT 1 FROM public.clips c WHERE c.twitch_clip_id = p_twitch_clip_id);
$$;

ALTER FUNCTION public.is_synced_clip(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_synced_clip(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_synced_clip(text) TO authenticated, service_role;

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
