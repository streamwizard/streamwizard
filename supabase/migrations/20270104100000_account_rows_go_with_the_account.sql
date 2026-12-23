-- Clip folders, overlay widgets, widget instances and widget library entries
-- go when their account goes, like every other table that points at
-- auth.users. delete_user_data_by_user_id
-- (20270104100200_delete_user_data_by_user_id.sql) still removes them first;
-- this covers a sign-in account that is removed on its own.
--
-- NOT VALID: the rows already there were checked by the constraint this
-- replaces, so nothing is scanned here. They are validated in
-- 20270104100100_validate_account_foreign_keys.sql, under a lighter lock.

ALTER TABLE public.clip_folders
  DROP CONSTRAINT IF EXISTS clip_folders_user_id_fkey,
  ADD CONSTRAINT clip_folders_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE NOT VALID;

ALTER TABLE public.overlay_widgets
  DROP CONSTRAINT IF EXISTS overlay_widgets_user_id_fkey,
  ADD CONSTRAINT overlay_widgets_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE NOT VALID;

ALTER TABLE public.overlay_widget_instances
  DROP CONSTRAINT IF EXISTS overlay_widget_instances_user_id_fkey,
  ADD CONSTRAINT overlay_widget_instances_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE NOT VALID;

ALTER TABLE public.overlay_widget_library_entries
  DROP CONSTRAINT IF EXISTS overlay_widget_library_entries_user_id_fkey,
  ADD CONSTRAINT overlay_widget_library_entries_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE NOT VALID;
