-- Folders for the media library.
--
-- A folder only says where a file is shown. The file's key in the bucket, and
-- with it the address overlays use, never changes when it moves.
--
-- Users read, create, rename and move their own folders with their own session.
-- Deleting goes through delete_user_asset_folder (service role), which moves
-- what is inside up one level: a folder never takes files with it.
-- user_assets stays read-only for users (20261003120000), so the server
-- actions write folder_id with the service role, scoped by user_id.
--
-- The rows go with the sign-in account (ON DELETE CASCADE).

SET lock_timeout = '10s';

CREATE TABLE public.user_asset_folders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  parent_folder_id uuid,
  name             text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_asset_folders_id_user_id_key UNIQUE (id, user_id),
  CONSTRAINT user_asset_folders_name_check
    CHECK (char_length(name) BETWEEN 1 AND 64 AND name = btrim(name)),
  CONSTRAINT user_asset_folders_parent_folder_id_check
    CHECK (parent_folder_id IS DISTINCT FROM id),
  -- Together with the owner, so a folder can't sit in someone else's.
  CONSTRAINT user_asset_folders_parent_folder_id_user_id_fkey
    FOREIGN KEY (parent_folder_id, user_id) REFERENCES public.user_asset_folders (id, user_id)
    ON DELETE CASCADE
);

CREATE INDEX user_asset_folders_user_id_idx ON public.user_asset_folders (user_id);

-- One name per place. NULLS NOT DISTINCT: the top level counts as a place too.
CREATE UNIQUE INDEX user_asset_folders_parent_folder_id_name_key
  ON public.user_asset_folders (parent_folder_id, user_id, lower(name)) NULLS NOT DISTINCT;

ALTER TABLE public.user_asset_folders ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own asset folders"
  ON public.user_asset_folders FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
CREATE POLICY "Users create own asset folders"
  ON public.user_asset_folders FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users change own asset folders"
  ON public.user_asset_folders FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

GRANT SELECT ON public.user_asset_folders TO authenticated;
GRANT INSERT (user_id, parent_folder_id, name) ON public.user_asset_folders TO authenticated;
GRANT UPDATE (parent_folder_id, name) ON public.user_asset_folders TO authenticated;

CREATE TRIGGER user_asset_folders_row_cap
  BEFORE INSERT ON public.user_asset_folders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '500');

-- No folder is its own ancestor. Security invoker: the walk only reads folders
-- of the row's own user, which the caller's RLS already lets them read.
CREATE FUNCTION public.user_asset_folders_no_cycle()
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
    pg_catalog.hashtextextended('user_asset_folders:' || NEW.user_id::text, 0));

  WHILE v_ancestor IS NOT NULL LOOP
    IF v_ancestor = NEW.id THEN
      RAISE EXCEPTION 'a media folder cannot be moved into itself' USING ERRCODE = 'check_violation';
    END IF;
    v_depth := v_depth + 1;
    IF v_depth > 32 THEN
      RAISE EXCEPTION 'media folders nest at most 32 deep' USING ERRCODE = 'check_violation';
    END IF;
    SELECT f.parent_folder_id INTO v_ancestor FROM public.user_asset_folders f WHERE f.id = v_ancestor;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.user_asset_folders_no_cycle() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER user_asset_folders_no_cycle
  BEFORE INSERT OR UPDATE OF parent_folder_id ON public.user_asset_folders
  FOR EACH ROW EXECUTE FUNCTION public.user_asset_folders_no_cycle();

-- Where a file is shown. Null is the top level. Should a folder go in another
-- way than the function below, its files move to the top level.
ALTER TABLE public.user_assets
  ADD COLUMN folder_id uuid,
  ADD CONSTRAINT user_assets_folder_id_user_id_fkey
    FOREIGN KEY (folder_id, user_id) REFERENCES public.user_asset_folders (id, user_id)
    ON DELETE SET NULL (folder_id);

-- Users can rename a file now. NOT VALID: rows already there are not read.
ALTER TABLE public.user_assets
  ADD CONSTRAINT user_assets_file_name_check CHECK (char_length(file_name) BETWEEN 1 AND 255) NOT VALID;

-- Deletes a folder and moves its files and subfolders up one level, in one
-- step. A subfolder whose name is taken there gets a number: "Raids (2)".
-- False when the user has no such folder. For the service role only: it takes
-- any user id.
CREATE FUNCTION public.delete_user_asset_folder(p_user_id uuid, p_folder_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_parent uuid;
  v_child record;
  v_name text;
  v_number integer;
BEGIN
  IF p_user_id IS NULL OR p_folder_id IS NULL THEN
    RAISE EXCEPTION 'delete_user_asset_folder: user and folder are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_asset_folders:' || p_user_id::text, 0));

  -- Its own name comes free, so a subfolder with the same name can take it.
  UPDATE public.user_asset_folders f SET name = f.id::text
  WHERE f.id = p_folder_id AND f.user_id = p_user_id
  RETURNING f.parent_folder_id INTO v_parent;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  FOR v_child IN
    SELECT f.id, f.name FROM public.user_asset_folders f
    WHERE f.parent_folder_id = p_folder_id AND f.user_id = p_user_id
    ORDER BY f.name
  LOOP
    v_name := v_child.name;
    v_number := 1;
    WHILE EXISTS (
      SELECT 1 FROM public.user_asset_folders s
      WHERE s.user_id = p_user_id AND s.parent_folder_id IS NOT DISTINCT FROM v_parent
        AND lower(s.name) = lower(v_name)
    ) LOOP
      v_number := v_number + 1;
      v_name := rtrim(left(v_child.name, 57)) || ' (' || v_number || ')';
    END LOOP;
    UPDATE public.user_asset_folders f SET parent_folder_id = v_parent, name = v_name WHERE f.id = v_child.id;
  END LOOP;

  UPDATE public.user_assets a SET folder_id = v_parent
  WHERE a.folder_id = p_folder_id AND a.user_id = p_user_id;

  DELETE FROM public.user_asset_folders f WHERE f.id = p_folder_id AND f.user_id = p_user_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_asset_folder(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_asset_folder(uuid, uuid) TO service_role;

RESET lock_timeout;
