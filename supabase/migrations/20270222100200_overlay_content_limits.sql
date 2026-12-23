-- Row caps and size checks for tables a signed-in user writes directly:
-- overlays, their items and groups, placed widgets, library entries, clips in
-- folders, state definitions and the beta feedback form.
--
-- Every number sits at or above what the app itself accepts, so a save the app
-- lets through is never refused here. Sizes are NOT VALID and caps count on
-- insert: this migration doesn't read or change stored rows. An owner past a cap
-- keeps every row and can edit it; a row past a size has to fit at its next save.

SET lock_timeout = '10s';

-- 1. The row cap function -----------------------------------------------------------------
-- From the body in 20270207120100_content_row_caps.sql, with two additions:
-- * It also runs for an UPDATE that moves a row to another owner (an overlay
--   item to another overlay). Any other update passes, as before.
-- * A third argument names the key column of a table without an id, whose
--   primary key is the owner column plus that column.
CREATE OR REPLACE FUNCTION public.enforce_owner_row_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_owner_column CONSTANT text := TG_ARGV[0];
  v_cap CONSTANT integer := TG_ARGV[1]::integer;
  v_key_column CONSTANT text := coalesce(TG_ARGV[2], 'id');
  v_owner text;
  v_exists boolean;
  v_count bigint;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- A row this owner already has adds nothing, so an upsert works at the cap.
  IF TG_OP = 'UPDATE' THEN
    EXECUTE pg_catalog.format('SELECT ($1).%1$I IS NOT DISTINCT FROM ($2).%1$I', v_owner_column)
      INTO v_exists USING OLD, NEW;
  ELSE
    EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM %1$I.%2$I t WHERE t.%3$I = ($1).%3$I AND t.%4$I = ($1).%4$I)',
                              TG_TABLE_SCHEMA, TG_TABLE_NAME, v_key_column, v_owner_column)
      INTO v_exists USING NEW;
  END IF;
  IF v_exists THEN
    RETURN NEW;
  END IF;

  -- One new row at a time per owner, so the count below is exact.
  EXECUTE pg_catalog.format('SELECT ($1).%I::text', v_owner_column) INTO v_owner USING NEW;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    TG_TABLE_NAME || ':' || v_owner, 0));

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

-- 2. Row caps -----------------------------------------------------------------------------
-- Overlays: 500 per user. The dashboard's lists read 200 to 1000 of them.
CREATE OR REPLACE TRIGGER overlay_scenes_row_cap
  BEFORE INSERT ON public.overlay_scenes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '500');

-- Items: 500 per overlay, the most the editor saves and an import takes
-- (apps/web-streamwizard/src/schemas/overlay-actions.ts, overlay-export.ts).
CREATE OR REPLACE TRIGGER overlay_items_row_cap
  BEFORE INSERT OR UPDATE OF scene_id ON public.overlay_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('scene_id', '500');

-- Groups: the editor saves at most 500 too, but writes the new ones before it
-- deletes the ones that are gone, so for a moment both are there.
CREATE OR REPLACE TRIGGER overlay_item_groups_row_cap
  BEFORE INSERT OR UPDATE OF scene_id ON public.overlay_item_groups
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('scene_id', '1000');

-- Placed widgets (overlay_widget_instances) are unique per overlay item, so
-- the cap on items covers them.

-- Library entries: one per widget, since each entry stores a copy of the
-- widget, and 50 per user. The app sets no number.
CREATE OR REPLACE TRIGGER overlay_widget_library_entries_one_per_widget
  BEFORE INSERT ON public.overlay_widget_library_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('widget_id', '1');
CREATE OR REPLACE TRIGGER overlay_widget_library_entries_row_cap
  BEFORE INSERT ON public.overlay_widget_library_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '50');

-- Clips in folders: a row per clip per folder, and a channel can have tens of
-- thousands of clips.
CREATE OR REPLACE TRIGGER clip_folder_junction_row_cap
  BEFORE INSERT ON public.clip_folder_junction
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '100000');

-- State definitions: a user has at most 200 state keys (enforce_user_state_key_cap).
CREATE OR REPLACE TRIGGER user_state_definitions_row_cap
  BEFORE INSERT OR UPDATE OF user_id ON public.user_state_definitions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '200', 'key');

-- 3. Sizes --------------------------------------------------------------------------------
-- Overlay names take 100 characters; every duplicate adds " (Copy)". A slug is
-- up to 48 characters of the name and a 16-character suffix.
ALTER TABLE public.overlay_scenes
  ADD CONSTRAINT overlay_scenes_size_check CHECK (
        char_length(name) <= 500
    AND char_length(slug) <= 200
  ) NOT VALID;

-- Labels take 100 characters. A config is only bounded by the save request,
-- which carries at most 1 MB.
ALTER TABLE public.overlay_items
  ADD CONSTRAINT overlay_items_size_check CHECK (
        char_length(type) <= 100
    AND char_length(label) <= 200
    AND octet_length(config::text) <= 1048576
  ) NOT VALID;

-- The overlay API takes 16 KB of widget state as JSON; jsonb writes the same
-- value with spaces, which can add up to half again.
ALTER TABLE public.overlay_widget_instances
  ADD CONSTRAINT overlay_widget_instances_size_check CHECK (
        octet_length(field_values::text) <= 1048576
    AND octet_length(widget_state::text) <= 32768
  ) NOT VALID;

-- Same numbers as the widget itself. The copy in source is as large as the
-- widget may be, and only the trigger writes it.
ALTER TABLE public.overlay_widget_library_entries
  ADD CONSTRAINT overlay_widget_library_entries_size_check CHECK (
        char_length(title) <= 200
    AND char_length(description) <= 2000
    AND cardinality(tags) <= 20
    AND char_length(array_to_string(tags, '')) <= 1000
  ) NOT VALID;

-- overlay_widgets_size_check counts the source files in characters, which are
-- up to four bytes each. A save request carries at most 1 MB for all of them.
ALTER TABLE public.overlay_widgets
  ADD CONSTRAINT overlay_widgets_total_size_check CHECK (
    octet_length(html) + octet_length(js) + octet_length(extra_css) + octet_length(fields::text) <= 4194304
  ) NOT VALID;

-- A Twitch clip id is at most 128 characters.
ALTER TABLE public.clip_folder_junction
  ADD CONSTRAINT clip_folder_junction_clip_id_size_check CHECK (char_length(clip_id) <= 200) NOT VALID;

-- One row per user; nothing in the app writes it now.
ALTER TABLE public.obs_beta_feedback
  ADD CONSTRAINT obs_beta_feedback_size_check CHECK (
        octet_length(tester_info::text) <= 262144
    AND octet_length(responses::text) <= 262144
    AND octet_length(overall::text) <= 262144
  ) NOT VALID;

-- 4. The size of a whole overlay ------------------------------------------------------------
-- An overlay loads with all its items at once, and the overlay page serves at
-- most 4 MB of item settings (MAX_OVERLAY_CONFIG_BYTES in
-- packages/supabase/src/queries/overlays/overlays.ts). A save that would make
-- the overlay larger is refused here, so it fails in the editor and not on
-- stream. The editor and an import send at most 1 MB for the whole overlay.
--
-- Once per statement, for the overlays it touched. Two triggers, because a
-- trigger with a transition table handles one event.
CREATE OR REPLACE FUNCTION public.enforce_overlay_config_size()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.overlay_items i
    WHERE i.scene_id IN (SELECT n.scene_id FROM new_items n)
    GROUP BY i.scene_id
    HAVING sum(octet_length(i.config::text)) > 4194304
  ) THEN
    RAISE EXCEPTION 'overlay_items size limit reached (4 MB per overlay)'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_overlay_config_size() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER overlay_items_config_size_insert
  AFTER INSERT ON public.overlay_items
  REFERENCING NEW TABLE AS new_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_overlay_config_size();
CREATE OR REPLACE TRIGGER overlay_items_config_size_update
  AFTER UPDATE ON public.overlay_items
  REFERENCING NEW TABLE AS new_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_overlay_config_size();

RESET lock_timeout;
