-- A widget has one library entry (20270222100200), so publishing it again
-- updates that entry. An update by the author sends the entry back to review
-- with a fresh copy of the widget when the listing (title, description, tags)
-- or the widget itself changed since the last submission. Writing the same
-- listing for an unchanged widget leaves an approved entry as it is.
--
-- Both functions start from their latest bodies (20261028130700 and
-- 20261222162000). Reviewers still see exactly what an approval publishes:
-- the copy changes only together with is_approved = false and review_hash.

CREATE OR REPLACE FUNCTION public.overlay_widget_library_entries_reset_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND (
    (NEW.title, NEW.description, NEW.tags) IS DISTINCT FROM (OLD.title, OLD.description, OLD.tags)
    OR public.overlay_widget_source_snapshot(NEW.widget_id) IS DISTINCT FROM OLD.source
  ) THEN
    NEW.is_approved := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.overlay_widget_library_entries_reset_approval() FROM PUBLIC, anon, authenticated;

-- Runs after the one above: triggers fire in name order.
CREATE OR REPLACE FUNCTION public.overlay_widget_library_entries_snapshot_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (
    NOT NEW.is_approved AND (
      current_user IN ('authenticated', 'anon')
      OR (NEW.title, NEW.description, NEW.tags) IS DISTINCT FROM (OLD.title, OLD.description, OLD.tags)
    )
  ) THEN
    NEW.source := public.overlay_widget_source_snapshot(NEW.widget_id);
    IF NEW.source IS NULL THEN
      RAISE EXCEPTION 'widget % not found', NEW.widget_id USING ERRCODE = 'foreign_key_violation';
    END IF;
  ELSE
    NEW.source := OLD.source;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.overlay_widget_library_entries_snapshot_source() FROM PUBLIC, anon, authenticated;
