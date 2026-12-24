-- One save of the overlay editor, whole or not at all: its size, items and
-- groups. The save action (apps/web-streamwizard/src/actions/overlays/items.ts)
-- reads the overlay, works out what changed and sends only that.
--
-- p_read is the overlay as that action read it. The function locks the overlay
-- and compares, so of two saves at the same moment the second one waits and is
-- then refused with OV409: it was worked out from an overlay that is gone.
--
-- Security invoker: the owner saves under RLS, and the row caps and size
-- limits of 20270222100200 count as for any other write.

CREATE OR REPLACE FUNCTION public.save_overlay_scene(
  p_scene_id uuid,
  -- {"width", "height", "items": [{"id", "updated_at"}], "groups": [{"id", "parent_group_id", "label"}]}
  p_read jsonb,
  p_width integer,
  p_height integer,
  -- Changed and new rows, each with every column the editor writes.
  p_items jsonb,
  p_groups jsonb,
  p_delete_item_ids uuid[],
  p_delete_group_ids uuid[]
)
-- {"scene": {...}, "items": [the changed and new rows]}, as stored.
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_scene public.overlay_scenes%ROWTYPE;
  v_groups integer;
  v_items jsonb;
BEGIN
  -- FOR UPDATE also makes an item that is being added elsewhere wait: its
  -- foreign key needs this row.
  SELECT * INTO v_scene FROM public.overlay_scenes s WHERE s.id = p_scene_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'overlay not found' USING ERRCODE = 'P0002';
  END IF;
  -- A write to an item that doesn't go through this function waits as well.
  PERFORM 1 FROM public.overlay_items i WHERE i.scene_id = p_scene_id ORDER BY i.id FOR UPDATE;

  IF v_scene.width IS DISTINCT FROM (p_read ->> 'width')::integer
    OR v_scene.height IS DISTINCT FROM (p_read ->> 'height')::integer
    OR EXISTS (
      SELECT 1
      FROM (SELECT i.id, i.updated_at FROM public.overlay_items i WHERE i.scene_id = p_scene_id) stored
      FULL JOIN pg_catalog.jsonb_to_recordset(p_read -> 'items') AS r (id uuid, updated_at timestamptz) USING (id)
      WHERE stored.updated_at IS DISTINCT FROM r.updated_at
    )
    OR EXISTS (
      SELECT 1
      FROM (SELECT g.id, g.parent_group_id, g.label FROM public.overlay_item_groups g WHERE g.scene_id = p_scene_id) stored
      FULL JOIN pg_catalog.jsonb_to_recordset(p_read -> 'groups') AS r (id uuid, parent_group_id uuid, label text) USING (id)
      WHERE (stored.label, stored.parent_group_id) IS DISTINCT FROM (r.label, r.parent_group_id)
    )
  THEN
    RAISE EXCEPTION 'overlay changed since it was read' USING ERRCODE = 'OV409';
  END IF;

  -- Groups first, because items point at them. Items that are gone make room
  -- for new ones before those are counted.
  INSERT INTO public.overlay_item_groups AS g (id, scene_id, parent_group_id, label)
  SELECT r.id, p_scene_id, r.parent_group_id, r.label
  FROM pg_catalog.jsonb_populate_recordset(NULL::public.overlay_item_groups, p_groups) r
  ON CONFLICT (id) DO UPDATE SET parent_group_id = excluded.parent_group_id, label = excluded.label
    WHERE g.scene_id = p_scene_id;
  GET DIAGNOSTICS v_groups = ROW_COUNT;
  IF v_groups <> pg_catalog.jsonb_array_length(p_groups) THEN
    RAISE EXCEPTION 'a group sits in another overlay' USING ERRCODE = 'unique_violation';
  END IF;

  DELETE FROM public.overlay_items i WHERE i.scene_id = p_scene_id AND i.id = ANY (p_delete_item_ids);

  -- A new column of overlay_items goes in both lists, with a fallback for the
  -- app version that doesn't send it yet.
  WITH changed AS (
    UPDATE public.overlay_items i
    SET type = r.type, x = r.x, y = r.y, anchor_x = r.anchor_x, anchor_y = r.anchor_y, w = r.w, h = r.h,
        design_w = r.design_w, design_h = r.design_h, crop_top = r.crop_top, crop_right = r.crop_right,
        crop_bottom = r.crop_bottom, crop_left = r.crop_left, z_index = r.z_index, rotation = r.rotation,
        flip_h = r.flip_h, flip_v = r.flip_v, opacity = r.opacity, is_visible = r.is_visible,
        is_locked = r.is_locked, label = r.label, group_id = r.group_id, config = r.config
    FROM pg_catalog.jsonb_populate_recordset(NULL::public.overlay_items, p_items) r
    WHERE i.id = r.id AND i.scene_id = p_scene_id
    RETURNING i.*
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)), '[]'::jsonb) INTO v_items FROM changed c;

  -- An id that sits in another overlay is refused by the primary key.
  WITH added AS (
    INSERT INTO public.overlay_items (
      id, scene_id, type, x, y, anchor_x, anchor_y, w, h, design_w, design_h, crop_top, crop_right,
      crop_bottom, crop_left, z_index, rotation, flip_h, flip_v, opacity, is_visible, is_locked,
      label, group_id, config)
    SELECT
      r.id, p_scene_id, r.type, r.x, r.y, r.anchor_x, r.anchor_y, r.w, r.h, r.design_w, r.design_h, r.crop_top, r.crop_right,
      r.crop_bottom, r.crop_left, r.z_index, r.rotation, r.flip_h, r.flip_v, r.opacity, r.is_visible, r.is_locked,
      r.label, r.group_id, r.config
    FROM pg_catalog.jsonb_populate_recordset(NULL::public.overlay_items, p_items) r
    WHERE NOT EXISTS (SELECT 1 FROM public.overlay_items i WHERE i.id = r.id AND i.scene_id = p_scene_id)
    RETURNING *
  )
  SELECT v_items || coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a)), '[]'::jsonb) INTO v_items FROM added a;

  -- Last, when no item points at them any more.
  DELETE FROM public.overlay_item_groups g WHERE g.scene_id = p_scene_id AND g.id = ANY (p_delete_group_ids);

  IF (v_scene.width, v_scene.height) IS DISTINCT FROM (p_width, p_height) THEN
    UPDATE public.overlay_scenes s SET width = p_width, height = p_height WHERE s.id = p_scene_id RETURNING * INTO v_scene;
  END IF;

  RETURN pg_catalog.jsonb_build_object('scene', pg_catalog.to_jsonb(v_scene), 'items', v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.save_overlay_scene(uuid, jsonb, integer, integer, jsonb, jsonb, uuid[], uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_overlay_scene(uuid, jsonb, integer, integer, jsonb, jsonb, uuid[], uuid[]) TO authenticated;
