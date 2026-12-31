-- The clips widget with folders as its source. The app used to read the ids of
-- all clips in the folders and send them back with every lookup. A request can
-- carry only so many of them, and a read gives 1000 at most, so a big folder
-- failed or lost clips. Now the app sends the folders, and the database finds
-- the clips.
--
-- The owner is checked on the folder's entries and not on the clips: a folder
-- can hold clips of other channels.
--
-- Service role only: web-overlay for the live widget and web-streamwizard for
-- the preview in the editor, which take the owner from the overlay or the session.

-- Every clip in one or more folders, each one once. The caller adds the filters,
-- the order and the limit.
CREATE OR REPLACE FUNCTION public.clips_in_folders(p_user_id uuid, p_folder_ids uuid[])
RETURNS SETOF public.clips
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT c.*
    FROM public.clips c
   WHERE c.twitch_clip_id IN (
     SELECT j.clip_id
       FROM public.clip_folder_junction j
      WHERE j.user_id = p_user_id
        AND j.folder_id = ANY (p_folder_ids)
   );
$$;

REVOKE EXECUTE ON FUNCTION public.clips_in_folders(uuid, uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clips_in_folders(uuid, uuid[]) TO service_role;

-- pick_random_overlay_clip for the clips in folders.
CREATE OR REPLACE FUNCTION public.pick_random_clip_in_folders(
  p_user_id uuid,
  p_folder_ids uuid[],
  p_game_ids text[],
  p_creator_ids text[],
  p_is_featured_only boolean,
  p_min_view_count integer,
  p_start timestamptz,
  p_end timestamptz,
  p_exclude_twitch_ids text[]
)
RETURNS SETOF public.clips
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT *
    FROM public.pick_random_overlay_clip(
      NULL, NULL,
      ARRAY(
        SELECT j.clip_id
          FROM public.clip_folder_junction j
         WHERE j.user_id = p_user_id
           AND j.folder_id = ANY (p_folder_ids)
      ),
      p_game_ids, p_creator_ids, p_is_featured_only, p_min_view_count, p_start, p_end, p_exclude_twitch_ids
    );
$$;

REVOKE EXECUTE ON FUNCTION public.pick_random_clip_in_folders(uuid, uuid[], text[], text[], boolean, integer, timestamptz, timestamptz, text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pick_random_clip_in_folders(uuid, uuid[], text[], text[], boolean, integer, timestamptz, timestamptz, text[]) TO service_role;
