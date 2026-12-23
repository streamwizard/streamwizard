-- The reset rule of 20270224120000 for walking stats widgets that were placed
-- before it: once, for every owner without a rule for 'distance' whose widget is
-- set to start at 0 when the stream goes live. The setting is read the same way.
--
-- Its own file, so the triggers are already in place and nothing placed in
-- between is missed. It reads the overlays, locks none of their rows and adds
-- at most one small row per user.

INSERT INTO public.user_state_definitions (user_id, key, reset_policy, reset_value, reset_grace_seconds)
SELECT DISTINCT s.user_id, 'distance', 'stream', '{"m": 0}'::jsonb, 900
FROM public.overlay_widgets w
JOIN public.overlay_scenes s ON s.user_id = w.user_id
JOIN public.overlay_items i ON i.scene_id = s.id AND i.type = 'custom_widget' AND i.config ->> 'widget_id' = w.id::text
LEFT JOIN public.overlay_widget_instances wi ON wi.overlay_item_id = i.id
WHERE jsonb_path_exists(w.fields, '$.**.distanceReset')
  AND coalesce(
        nullif(CASE WHEN i.config ? 'field_values' THEN i.config #>> '{field_values,distanceReset}'
                    ELSE wi.field_values ->> 'distanceReset' END, ''),
        jsonb_path_query_first(w.fields, '$.**.distanceReset.value') #>> '{}',
        'stream') = 'stream'
ON CONFLICT (user_id, key) DO NOTHING;
