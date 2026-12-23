-- How many rows a signed-in user can insert into the tables they write
-- directly: 1000 clip folders and 1000 custom widgets per user, and 1000 chat
-- command rows per channel. The dashboard reads each of these lists in one
-- request, which returns at most 1000 rows, so a longer list was never shown
-- in full. The app itself sets no number.
--
-- One function for all three: the trigger names the owner column and the cap.
-- Every row of the owner counts, whoever wrote it. Writing a row whose id
-- already exists adds nothing and passes, so an upsert still works at the cap.
--
-- Only inserts by the browser roles are checked. Server code and migrations
-- insert for many owners at once (sync_default_commands_for_channels adds a
-- command row to every channel); one full list must not stop those.
--
-- Security invoker: the owner reads all of their own rows through RLS.

CREATE OR REPLACE FUNCTION public.enforce_owner_row_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_owner_column CONSTANT text := TG_ARGV[0];
  v_cap CONSTANT integer := TG_ARGV[1]::integer;
  v_exists boolean;
  v_count bigint;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM %I.%I t WHERE t.id = ($1).id)',
                            TG_TABLE_SCHEMA, TG_TABLE_NAME)
    INTO v_exists USING NEW;
  IF v_exists THEN
    RETURN NEW;
  END IF;

  -- One new row at a time per owner, so the count below is exact.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    TG_TABLE_NAME || ':' || (pg_catalog.to_jsonb(NEW) ->> v_owner_column), 0));

  EXECUTE pg_catalog.format('SELECT count(*) FROM %I.%I t WHERE t.%I = ($1).%I',
                            TG_TABLE_SCHEMA, TG_TABLE_NAME, v_owner_column, v_owner_column)
    INTO v_count USING NEW;

  IF v_count >= v_cap THEN
    RAISE EXCEPTION '% row limit reached (%)', TG_TABLE_NAME, v_cap
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_owner_row_cap() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER clip_folders_row_cap
  BEFORE INSERT ON public.clip_folders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '1000');

CREATE OR REPLACE TRIGGER overlay_widgets_row_cap
  BEFORE INSERT ON public.overlay_widgets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '1000');

CREATE OR REPLACE TRIGGER commands_row_cap
  BEFORE INSERT ON public.commands
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('channel_id', '1000');
