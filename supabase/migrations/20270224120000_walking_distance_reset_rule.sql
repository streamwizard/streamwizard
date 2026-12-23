-- The walking stats widget's distance starts at 0 with a new stream when the
-- streamer's 'distance' state has a reset rule: reset_stream_states applies the
-- rows of user_state_definitions, and without a row a value is never reset.
--
-- From here on the rule comes with the widget. Placing it on an overlay writes
-- the rule, whichever way it got there (the editor, a template, a copy of an
-- overlay, an import): they all insert an overlay item. Its "Reset distance"
-- setting is part of that item too, so a later change of it is followed:
--   When stream goes live    the rule is on
--   Never (keep counting)    the rule is off
--   Every time the widget loads    nothing to do, the widget starts at 0 itself
-- The distance belongs to the channel, so with two of these widgets, one that
-- resets with the stream decides.
--
-- The widget is recognised by its distanceReset setting, which stays with it in
-- every copy, also after a streamer edited the code.

SET lock_timeout = '10s';

-- Security invoker: the owner reads their own overlays and widgets and writes
-- their own rule under RLS. Writes by the service role work the same.
CREATE FUNCTION public.sync_walking_distance_rule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_owners uuid[];
  v_with_stream uuid[];
  v_keep uuid[];
BEGIN
  -- Whose walking widget is in this write? Most saves have none and stop here.
  SELECT array_agg(DISTINCT s.user_id) INTO v_owners
  FROM new_items n
  JOIN public.overlay_scenes s ON s.id = n.scene_id
  JOIN public.overlay_widgets w ON w.user_id = s.user_id AND w.id::text = n.config ->> 'widget_id'
  WHERE n.type = 'custom_widget'
    AND pg_catalog.jsonb_path_exists(w.fields, '$.**.distanceReset');

  IF v_owners IS NULL THEN
    RETURN NULL;
  END IF;

  -- What the settings of all their walking widgets come to. The setting is read
  -- like the overlay page does: from the item, for an item from before that from
  -- its instance, and otherwise the widget's default.
  SELECT array_agg(o.user_id) FILTER (WHERE o.with_stream),
         array_agg(o.user_id) FILTER (WHERE o.keep AND NOT o.with_stream)
  INTO v_with_stream, v_keep
  FROM (
    SELECT s.user_id, bool_or(r.setting = 'stream') AS with_stream, bool_or(r.setting = 'keep') AS keep
    FROM public.overlay_scenes s
    JOIN public.overlay_items i ON i.scene_id = s.id AND i.type = 'custom_widget'
    JOIN public.overlay_widgets w ON w.user_id = s.user_id AND w.id::text = i.config ->> 'widget_id'
    LEFT JOIN public.overlay_widget_instances wi ON wi.overlay_item_id = i.id
    CROSS JOIN LATERAL (
      SELECT coalesce(
        nullif(CASE WHEN i.config ? 'field_values' THEN i.config #>> '{field_values,distanceReset}'
                    ELSE wi.field_values ->> 'distanceReset' END, ''),
        pg_catalog.jsonb_path_query_first(w.fields, '$.**.distanceReset.value') #>> '{}',
        'stream') AS setting
    ) r
    WHERE s.user_id = ANY (v_owners)
      AND pg_catalog.jsonb_path_exists(w.fields, '$.**.distanceReset')
    GROUP BY s.user_id
  ) o;

  UPDATE public.user_state_definitions d
  SET reset_policy = 'never', updated_at = now()
  WHERE d.user_id = ANY (v_keep) AND d.key = 'distance' AND d.reset_policy = 'stream';

  -- The numbers of 20260813160000: a gap under 15 minutes is a dropped stream
  -- that comes back, not a new one.
  INSERT INTO public.user_state_definitions AS d (user_id, key, reset_policy, reset_value, reset_grace_seconds)
  SELECT u.user_id, 'distance', 'stream', '{"m": 0}'::jsonb, 900
  FROM unnest(v_with_stream) AS u (user_id)
  ON CONFLICT (user_id, key) DO UPDATE SET reset_policy = 'stream', updated_at = now()
    WHERE d.reset_policy = 'never';

  RETURN NULL;
EXCEPTION
  -- The limit on rules per user. The overlay itself still has to save.
  WHEN check_violation THEN
    RAISE WARNING 'no reset rule for the walking distance: %', SQLERRM;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_walking_distance_rule() FROM PUBLIC, anon, authenticated;

-- Once per statement. Two triggers, because a trigger with a transition table
-- handles one event.
CREATE TRIGGER overlay_items_walking_distance_rule_insert
  AFTER INSERT ON public.overlay_items
  REFERENCING NEW TABLE AS new_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.sync_walking_distance_rule();
CREATE TRIGGER overlay_items_walking_distance_rule_update
  AFTER UPDATE ON public.overlay_items
  REFERENCING NEW TABLE AS new_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.sync_walking_distance_rule();

RESET lock_timeout;
