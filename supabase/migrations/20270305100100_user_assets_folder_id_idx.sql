-- For the folder foreign key (20270305100000) and for moving a folder's files.
CREATE INDEX CONCURRENTLY IF NOT EXISTS user_assets_folder_id_idx
  ON public.user_assets (folder_id) WHERE folder_id IS NOT NULL;
