-- One random clip for the clips overlay, read through the index on the owner.
--
-- Every filter is optional, written as "the parameter is null or the column
-- matches". A plain SQL function is planned once, for any parameter values, and
-- such a plan can't use an index for a filter that may be absent, so it read the
-- whole table. plpgsql with force_custom_plan plans each call with its actual
-- values: the filters that aren't used disappear, and the rest find the rows
-- through the index on user_id, broadcaster_id or twitch_clip_id.
--
-- Same parameters, same result and same callers (the service role only, from
-- the overlay app); the grants stay as they are.

CREATE OR REPLACE FUNCTION public.pick_random_overlay_clip(
  p_user_id uuid,
  p_broadcaster_id text,
  p_clip_twitch_ids text[],
  p_game_ids text[],
  p_creator_ids text[],
  p_is_featured_only boolean,
  p_min_view_count integer,
  p_start timestamptz,
  p_end timestamptz,
  p_exclude_twitch_ids text[]
)
RETURNS SETOF public.clips
LANGUAGE plpgsql
STABLE
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  RETURN QUERY
  SELECT c.*
    FROM public.clips c
   WHERE (p_user_id IS NULL OR c.user_id = p_user_id)
     AND (p_broadcaster_id IS NULL OR c.broadcaster_id = p_broadcaster_id)
     AND (p_clip_twitch_ids IS NULL OR c.twitch_clip_id = ANY (p_clip_twitch_ids))
     AND (array_length(p_game_ids, 1) IS NULL OR c.game_id = ANY (p_game_ids))
     AND (array_length(p_creator_ids, 1) IS NULL OR c.creator_id = ANY (p_creator_ids))
     AND (NOT coalesce(p_is_featured_only, false) OR c.is_featured)
     AND (coalesce(p_min_view_count, 0) = 0 OR coalesce(c.view_count, 0) >= p_min_view_count)
     AND (p_start IS NULL OR c.created_at_twitch >= p_start)
     AND (p_end IS NULL OR c.created_at_twitch <= p_end)
   -- Recently played clips rank last instead of being left out, so a streamer
   -- with three clips still rotates.
   ORDER BY
     CASE
       WHEN p_exclude_twitch_ids IS NULL THEN 0
       WHEN c.twitch_clip_id = ANY (p_exclude_twitch_ids) THEN 1
       ELSE 0
     END,
     random()
   LIMIT 1;
END $$;
