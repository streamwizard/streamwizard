-- A clip folder's parent is a folder of the same user, a folder is never its
-- own ancestor, and deleting a folder deletes its subfolders.
--
-- 1. The parent foreign key covers (parent_folder_id, user_id), so a subfolder
--    and its parent always have the same owner. ON DELETE CASCADE replaces the
--    app's child-by-child delete (deleteClipFolder in @repo/supabase).
-- 2. A folder can't be its own parent (check), or sit below itself further up
--    (trigger). Folders nest at most 32 deep.

-- 1. Same owner, and subfolders go with their parent ------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.clip_folders'::regclass AND conname = 'clip_folders_id_user_id_key') THEN
    ALTER TABLE public.clip_folders
      ADD CONSTRAINT clip_folders_id_user_id_key UNIQUE USING INDEX clip_folders_id_user_id_key;
  END IF;
END $$;

-- NOT VALID: new and changed rows are checked from now on; rows already there
-- are not scanned at deploy time.
ALTER TABLE public.clip_folders
  DROP CONSTRAINT IF EXISTS clip_folders_parent_folder_id_fkey,
  DROP CONSTRAINT IF EXISTS clip_folders_parent_folder_id_user_id_fkey,
  ADD CONSTRAINT clip_folders_parent_folder_id_user_id_fkey
    FOREIGN KEY (parent_folder_id, user_id) REFERENCES public.clip_folders (id, user_id)
    ON DELETE CASCADE NOT VALID;

-- 2. No folder is its own ancestor ---------------------------------------------------
ALTER TABLE public.clip_folders
  DROP CONSTRAINT IF EXISTS clip_folders_parent_folder_id_check,
  ADD CONSTRAINT clip_folders_parent_folder_id_check
    CHECK (parent_folder_id IS DISTINCT FROM id) NOT VALID;

-- Security invoker: the walk only reads folders of the row's own user (see 1),
-- which the caller's RLS already lets them read.
CREATE OR REPLACE FUNCTION public.clip_folders_no_cycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_ancestor uuid := NEW.parent_folder_id;
  v_depth integer := 0;
BEGIN
  IF v_ancestor IS NULL THEN
    RETURN NEW;
  END IF;

  -- One folder move at a time per user, so two moves can't close a loop between them.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clip_folders:' || NEW.user_id::text, 0));

  WHILE v_ancestor IS NOT NULL LOOP
    IF v_ancestor = NEW.id THEN
      RAISE EXCEPTION 'a clip folder cannot be moved into itself' USING ERRCODE = 'check_violation';
    END IF;
    v_depth := v_depth + 1;
    IF v_depth > 32 THEN
      RAISE EXCEPTION 'clip folders nest at most 32 deep' USING ERRCODE = 'check_violation';
    END IF;
    SELECT f.parent_folder_id INTO v_ancestor FROM public.clip_folders f WHERE f.id = v_ancestor;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.clip_folders_no_cycle() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER clip_folders_no_cycle
  BEFORE INSERT OR UPDATE OF parent_folder_id ON public.clip_folders
  FOR EACH ROW EXECUTE FUNCTION public.clip_folders_no_cycle();
