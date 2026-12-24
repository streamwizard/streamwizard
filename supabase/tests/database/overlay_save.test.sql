-- save_overlay_scene (20270226130000): a save of the overlay editor lands
-- whole or not at all, and only on the overlay it was worked out from.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('86100000-0000-4000-8000-0000000000a1', 'sw861-a@test.local', '{"provider":"email"}', '{}'),
  ('86100000-0000-4000-8000-0000000000b1', 'sw861-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('86100000-0000-4000-8000-0000000000a2', '86100000-0000-4000-8000-0000000000a1', 'A', 'sw861-a-aaaaaaaaaaaaaaaa'),
  ('86100000-0000-4000-8000-0000000000a3', '86100000-0000-4000-8000-0000000000a1', 'A2', 'sw861-c-aaaaaaaaaaaaaaaa'),
  ('86100000-0000-4000-8000-0000000000b2', '86100000-0000-4000-8000-0000000000b1', 'B', 'sw861-b-bbbbbbbbbbbbbbbb');
INSERT INTO public.overlay_item_groups (id, scene_id, label) VALUES
  ('86100000-0000-4000-8000-00000000ab01', '86100000-0000-4000-8000-0000000000a2', 'Header'),
  ('86100000-0000-4000-8000-00000000ab02', '86100000-0000-4000-8000-0000000000a2', 'Old');
INSERT INTO public.overlay_items (id, scene_id, type, label, group_id, updated_at) VALUES
  ('86100000-0000-4000-8000-0000000000c1', '86100000-0000-4000-8000-0000000000a2', 'text_widget', 'One', '86100000-0000-4000-8000-00000000ab01', now() - interval '1 day'),
  ('86100000-0000-4000-8000-0000000000c2', '86100000-0000-4000-8000-0000000000a2', 'text_widget', 'Two', '86100000-0000-4000-8000-00000000ab02', now() - interval '1 day'),
  ('86100000-0000-4000-8000-0000000000c3', '86100000-0000-4000-8000-0000000000a2', 'text_widget', 'Three', NULL, now() - interval '1 day'),
  ('86100000-0000-4000-8000-0000000000d1', '86100000-0000-4000-8000-0000000000a3', 'text_widget', 'Elsewhere', NULL, now() - interval '1 day'),
  ('86100000-0000-4000-8000-0000000000e1', '86100000-0000-4000-8000-0000000000b2', 'text_widget', 'Of B', NULL, now() - interval '1 day');

INSERT INTO public.overlay_item_groups (id, scene_id, label) VALUES
  ('86100000-0000-4000-8000-00000000ab09', '86100000-0000-4000-8000-0000000000a3', 'Elsewhere');

-- The overlay as the save action reads it, and an item as it sends it.
CREATE FUNCTION pg_temp.read(p_scene uuid DEFAULT '86100000-0000-4000-8000-0000000000a2') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object('width', s.width, 'height', s.height,
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'updated_at', i.updated_at)), '[]') FROM public.overlay_items i WHERE i.scene_id = s.id),
    'groups', (SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]') FROM public.overlay_item_groups g WHERE g.scene_id = s.id))
  FROM public.overlay_scenes s WHERE s.id = p_scene;
$$;
CREATE FUNCTION pg_temp.item(p_id text, p_label text, p_with jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', '86100000-0000-4000-8000-0000000000' || p_id, 'type', 'text_widget',
    'x', 10.3, 'y', 20, 'anchor_x', 'right', 'anchor_y', 'bottom', 'w', 110, 'h', 120, 'design_w', 130, 'design_h', 140,
    'crop_top', 1, 'crop_right', 2, 'crop_bottom', 3, 'crop_left', 4, 'z_index', 5, 'rotation', 6, 'flip_h', true, 'flip_v', true,
    'opacity', 0.5, 'is_visible', false, 'is_locked', true, 'label', p_label, 'group_id', NULL, 'config', '{"text": "Hi"}'::jsonb) || p_with;
$$;
CREATE FUNCTION pg_temp.save(
  p_items jsonb DEFAULT '[]', p_groups jsonb DEFAULT '[]', p_delete text[] DEFAULT '{}', p_delete_groups uuid[] DEFAULT '{}',
  p_read jsonb DEFAULT NULL, p_width integer DEFAULT 1920, p_scene uuid DEFAULT '86100000-0000-4000-8000-0000000000a2'
) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.save_overlay_scene(p_scene, coalesce(p_read, pg_temp.read(p_scene)), p_width, 1080, p_items, p_groups,
    (SELECT coalesce(array_agg(('86100000-0000-4000-8000-0000000000' || d)::uuid), '{}') FROM unnest(p_delete) d), p_delete_groups);
$$;
-- Everything a save can touch, to see that nothing changed.
CREATE FUNCTION pg_temp.stored() RETURNS text
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT md5(concat(
    (SELECT string_agg(s::text, ',' ORDER BY s.id) FROM public.overlay_scenes s),
    (SELECT string_agg(i::text, ',' ORDER BY i.id) FROM public.overlay_items i),
    (SELECT string_agg(g::text, ',' ORDER BY g.id) FROM public.overlay_item_groups g)));
$$;
CREATE FUNCTION pg_temp.labels(p_scene uuid DEFAULT '86100000-0000-4000-8000-0000000000a2') RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(label, ',' ORDER BY label) FROM public.overlay_items WHERE scene_id = p_scene;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, anon;

-- Who may call it --------------------------------------------------------------
SELECT ok(NOT prosecdef, 'it saves with the rights of the caller')
  FROM pg_proc WHERE proname = 'save_overlay_scene' AND pronamespace = 'public'::regnamespace;
SELECT ok(NOT has_function_privilege('anon', 'public.save_overlay_scene(uuid, jsonb, integer, integer, jsonb, jsonb, uuid[], uuid[])', 'EXECUTE'), 'only signed-in users may call it');
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT public.save_overlay_scene(NULL, NULL, 1, 1, NULL, NULL, NULL, NULL)', '42501', NULL, 'nobody saves signed out');

-- A failure halfway ------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"86100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
CREATE TEMP TABLE before AS SELECT pg_temp.stored() AS all_rows;

-- Each has good changes in every part, and one thing that can't be stored.
PREPARE halfway (jsonb, jsonb, integer) AS SELECT pg_temp.save(
  jsonb_build_array(pg_temp.item('c1', 'One changed'), pg_temp.item('c4', 'New'), $1),
  jsonb_build_array(jsonb_build_object('id', '86100000-0000-4000-8000-00000000ab03', 'parent_group_id', NULL, 'label', 'Added'), $2),
  ARRAY['c3'], ARRAY['86100000-0000-4000-8000-00000000ab02']::uuid[], p_width => $3);
CREATE FUNCTION pg_temp.group_row(p_label text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', '86100000-0000-4000-8000-00000000ab01', 'parent_group_id', NULL, 'label', p_label);
$$;
SELECT throws_ok($$EXECUTE halfway(pg_temp.item('c2', 'Two', '{"group_id": null}'), pg_temp.group_row(''), 1280)$$,
  '23514', NULL, 'a group that can''t be stored fails the save');
SELECT is(pg_temp.stored(), (SELECT all_rows FROM before), '... and leaves the overlay as it was');
SELECT throws_ok($$EXECUTE halfway(pg_temp.item('c2', 'Two', '{"crop_left": 500}'), pg_temp.group_row('Top'), 1280)$$,
  '23514', NULL, 'a changed item that can''t be stored fails the save');
SELECT is(pg_temp.stored(), (SELECT all_rows FROM before), '... and leaves the overlay as it was');
SELECT throws_ok($$EXECUTE halfway(pg_temp.item('c5', 'Five', '{"crop_left": 500}'), pg_temp.group_row('Top'), 1280)$$,
  '23514', NULL, 'a new item that can''t be stored fails the save');
SELECT is(pg_temp.stored(), (SELECT all_rows FROM before), '... and leaves the overlay as it was');
SELECT throws_ok($$EXECUTE halfway(pg_temp.item('c5', 'Five', '{"group_id": "86100000-0000-4000-8000-00000000abff"}'), pg_temp.group_row('Top'), 1280)$$,
  '23503', NULL, 'an item in a group that isn''t there fails the save');
SELECT throws_ok($$EXECUTE halfway(pg_temp.item('c2', 'Two'), pg_temp.group_row('Top'), NULL)$$,
  '23502', NULL, 'a size that can''t be stored, the last write, fails the save');
SELECT is(pg_temp.stored(), (SELECT all_rows FROM before), '... and leaves the overlay as it was');

-- A save on an overlay that changed ----------------------------------------------
CREATE TEMP TABLE read_before AS SELECT pg_temp.read() AS r;
PREPARE behind AS SELECT pg_temp.save(jsonb_build_array(pg_temp.item('c1', 'One changed')), p_read => (SELECT r FROM read_before));
CREATE FUNCTION pg_temp.refused_after(p_change text, p_what text) RETURNS SETOF text
LANGUAGE plpgsql AS $$
DECLARE
  v_after text;
BEGIN
  -- The change is undone again by the handler, the results are kept.
  BEGIN
    EXECUTE p_change;
    v_after := pg_temp.stored();
    RETURN NEXT throws_ok('EXECUTE behind', 'OV409', NULL, 'refused after ' || p_what);
    IF pg_temp.stored() <> v_after THEN
      RETURN NEXT fail('... but something was written');
    END IF;
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
END;
$$;
SELECT pg_temp.refused_after($$UPDATE public.overlay_items SET label = 'x' WHERE id = '86100000-0000-4000-8000-0000000000c3'$$, 'another item changed');
SELECT pg_temp.refused_after($$INSERT INTO public.overlay_items (scene_id) VALUES ('86100000-0000-4000-8000-0000000000a2')$$, 'an item was added');
SELECT pg_temp.refused_after($$DELETE FROM public.overlay_items WHERE id = '86100000-0000-4000-8000-0000000000c3'$$, 'an item was removed');
SELECT pg_temp.refused_after($$UPDATE public.overlay_item_groups SET label = 'x' WHERE id = '86100000-0000-4000-8000-00000000ab02'$$, 'a group was renamed');
SELECT pg_temp.refused_after($$UPDATE public.overlay_item_groups SET parent_group_id = '86100000-0000-4000-8000-00000000ab01' WHERE id = '86100000-0000-4000-8000-00000000ab02'$$, 'a group was moved');
SELECT pg_temp.refused_after($$UPDATE public.overlay_scenes SET width = 1280 WHERE id = '86100000-0000-4000-8000-0000000000a2'$$, 'the size changed');

-- A whole save -------------------------------------------------------------------
UPDATE public.overlay_scenes SET name = 'Renamed' WHERE id = '86100000-0000-4000-8000-0000000000a2';
CREATE TEMP TABLE result AS SELECT pg_temp.save(
  jsonb_build_array(
    pg_temp.item('c1', 'One changed', '{"group_id": "86100000-0000-4000-8000-00000000ab03"}'),
    pg_temp.item('c2', 'Two changed'),
    pg_temp.item('c4', 'New')),
  '[{"id": "86100000-0000-4000-8000-00000000ab03", "parent_group_id": "86100000-0000-4000-8000-00000000ab01", "label": "Inside"},
    {"id": "86100000-0000-4000-8000-00000000ab01", "parent_group_id": null, "label": "Top"}]',
  ARRAY['c3'], ARRAY['86100000-0000-4000-8000-00000000ab02']::uuid[], (SELECT r FROM read_before), 1280) AS r;
SELECT is(pg_temp.labels(), 'New,One changed,Two changed', 'a save changes, adds and removes items; renaming the overlay meanwhile is no change');
SELECT is((SELECT string_agg(g.label || coalesce(' in ' || p.label, ''), ', ' ORDER BY g.label) FROM public.overlay_item_groups g
  LEFT JOIN public.overlay_item_groups p ON p.id = g.parent_group_id WHERE g.scene_id = '86100000-0000-4000-8000-0000000000a2'),
  'Inside in Top, Top', '... and groups');
SELECT is((SELECT r -> 'scene' FROM result), (SELECT to_jsonb(s) FROM public.overlay_scenes s WHERE s.id = '86100000-0000-4000-8000-0000000000a2'),
  'it answers with the stored overlay');
SELECT is((SELECT (r -> 'scene' ->> 'width')::integer FROM result), 1280, '... in its new size');
SELECT results_eq(
  $$SELECT item FROM result, jsonb_array_elements(r -> 'items') AS item ORDER BY item ->> 'id'$$,
  $$SELECT to_jsonb(i) FROM public.overlay_items i WHERE i.scene_id = '86100000-0000-4000-8000-0000000000a2' ORDER BY i.id::text$$,
  '... and the rows it wrote');

-- Every column of the table is one the save writes, or one the database fills.
SELECT results_eq(
  $$SELECT column_name::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'overlay_items'
      AND column_name NOT IN ('scene_id', 'created_at', 'updated_at') ORDER BY 1$$,
  $$SELECT jsonb_object_keys(pg_temp.item('c4', 'New')) COLLATE "C" ORDER BY 1$$,
  'this test sends every column of an item');
SELECT is((SELECT to_jsonb(i) - 'scene_id' - 'created_at' - 'updated_at' FROM public.overlay_items i WHERE i.id = '86100000-0000-4000-8000-0000000000c4'),
  pg_temp.item('c4', 'New'), 'a new item is stored with all of them');
SELECT is((SELECT to_jsonb(i) - 'scene_id' - 'created_at' - 'updated_at' FROM public.overlay_items i WHERE i.id = '86100000-0000-4000-8000-0000000000c2'),
  pg_temp.item('c2', 'Two changed'), 'a changed item too');
SELECT lives_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.item('c4', 'New again')), p_width => 1280)$$, 'the next save goes on from there');

-- Other overlays -------------------------------------------------------------------
UPDATE before SET all_rows = pg_temp.stored();
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.item('d1', 'Mine')), p_width => 1280)$$, '23505', NULL,
  'an item of another overlay isn''t taken over');
SELECT throws_ok($$SELECT pg_temp.save(p_groups => '[{"id": "86100000-0000-4000-8000-00000000ab09", "label": "Mine"}]', p_width => 1280)$$, '23505', NULL,
  'nor is a group');
SELECT lives_ok($$SELECT pg_temp.save(p_delete => ARRAY['d1'], p_delete_groups => ARRAY['86100000-0000-4000-8000-00000000ab09']::uuid[], p_width => 1280)$$,
  'and neither is deleted');
SELECT throws_ok($$SELECT public.save_overlay_scene('86100000-0000-4000-8000-0000000000b2',
  '{"width": 1920, "height": 1080, "items": [], "groups": []}', 1280, 1080, '[]', '[]', '{}', '{}')$$,
  'P0002', NULL, 'someone else''s overlay is not found');
SELECT is(pg_temp.stored(), (SELECT all_rows FROM before), 'none of that changed anything');

-- Limits -----------------------------------------------------------------------------
SELECT lives_ok($$SELECT pg_temp.save(
  (SELECT jsonb_agg(pg_temp.item('c4', 'n' || n) || jsonb_build_object('id', gen_random_uuid())) FROM generate_series(1, 497) n), p_width => 1280)$$,
  'an overlay takes 500 items');
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.item('c6', 'Six')), p_width => 1280)$$, '23514', NULL, 'and no more');
SELECT lives_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.item('c6', 'Six')), p_delete => ARRAY['c4'], p_width => 1280)$$,
  'a full overlay can still swap one item for another');

-- What comes with placing an item -------------------------------------------------------
INSERT INTO public.overlay_widgets (id, user_id, name, fields) VALUES ('86100000-0000-4000-8000-0000000000f1',
  '86100000-0000-4000-8000-0000000000a1', 'Walk', '{"distanceReset": {"type": "dropdown", "value": "stream"}}');
SELECT lives_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.item('d2', 'Walk',
  '{"type": "custom_widget", "config": {"widget_id": "86100000-0000-4000-8000-0000000000f1"}}')), p_scene => '86100000-0000-4000-8000-0000000000a3')$$,
  'a walking widget is saved');
SELECT is((SELECT reset_policy FROM public.user_state_definitions WHERE user_id = '86100000-0000-4000-8000-0000000000a1' AND key = 'distance'),
  'stream', '... with its reset rule');

SELECT * FROM finish();
ROLLBACK;
