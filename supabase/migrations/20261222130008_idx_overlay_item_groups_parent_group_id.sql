-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on overlay_item_groups(parent_group_id, scene_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY overlay_item_groups_parent_group_id_scene_id_idx ON public.overlay_item_groups (parent_group_id, scene_id);
