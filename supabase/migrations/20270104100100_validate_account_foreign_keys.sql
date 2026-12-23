-- Validates the foreign keys 20270104100000_account_rows_go_with_the_account.sql
-- added as NOT VALID. In its own migration so the scan doesn't hold that
-- migration's lock: VALIDATE lets reads and writes on both tables go on.

ALTER TABLE public.clip_folders VALIDATE CONSTRAINT clip_folders_user_id_fkey;
ALTER TABLE public.overlay_widgets VALIDATE CONSTRAINT overlay_widgets_user_id_fkey;
ALTER TABLE public.overlay_widget_instances VALIDATE CONSTRAINT overlay_widget_instances_user_id_fkey;
ALTER TABLE public.overlay_widget_library_entries VALIDATE CONSTRAINT overlay_widget_library_entries_user_id_fkey;
