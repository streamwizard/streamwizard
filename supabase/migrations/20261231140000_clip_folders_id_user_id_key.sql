-- A subfolder points at its parent together with the owner
-- (20261231140100_clip_folder_parent_ownership.sql), which needs this key.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS clip_folders_id_user_id_key
    ON public.clip_folders (id, user_id);
