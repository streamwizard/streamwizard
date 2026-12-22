-- SW-542: the widget library reviews, publishes and installs a snapshot of the
-- widget source.
--
-- * overlay_widget_library_entries.source holds a copy of the widget, taken
--   when the author submits it and again when they edit the listing (which
--   sends it back to review). Moderators see exactly what approval publishes,
--   and installs copy that, not the author's live widget.
-- * A listing points at the author's own widget.
-- * An install counts once per user.
--
-- Existing entries get a snapshot of their widget as it is now, and keep their
-- approval and install count.

SET lock_timeout = '10s';

ALTER TABLE public.overlay_widget_library_entries ADD COLUMN IF NOT EXISTS source jsonb;

COMMENT ON COLUMN public.overlay_widget_library_entries.source IS
  'Widget source (name, description, html, js, extra_css, fields, tags) copied at submission and on each re-submission; review and install use this, never the live widget.';

CREATE OR REPLACE FUNCTION public.overlay_widget_source_snapshot(p_widget_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'name', w.name, 'description', w.description, 'html', w.html, 'js', w.js,
    'extra_css', w.extra_css, 'fields', w.fields, 'tags', w.tags
  )
  FROM public.overlay_widgets w
  WHERE w.id = p_widget_id;
$$;

-- Security invoker: the submitting author reads their own widget under RLS.
REVOKE ALL ON FUNCTION public.overlay_widget_source_snapshot(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.overlay_widget_source_snapshot(uuid) TO authenticated, service_role;

-- Every entry has a widget (NOT NULL, foreign key), so none stays without one.
UPDATE public.overlay_widget_library_entries
SET source = public.overlay_widget_source_snapshot(widget_id)
WHERE source IS NULL;

-- Runs after overlay_widget_library_entries_reset_approval (20261028130700,
-- unchanged): triggers fire in name order, so a listing edit by the author has
-- already gone back to unapproved here. Approval never re-reads the widget.
CREATE OR REPLACE FUNCTION public.overlay_widget_library_entries_snapshot_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (
    NOT NEW.is_approved
    AND (NEW.title, NEW.description, NEW.tags) IS DISTINCT FROM (OLD.title, OLD.description, OLD.tags)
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

CREATE OR REPLACE TRIGGER overlay_widget_library_entries_snapshot_source
  BEFORE INSERT OR UPDATE ON public.overlay_widget_library_entries
  FOR EACH ROW EXECUTE FUNCTION public.overlay_widget_library_entries_snapshot_source();

-- Readable like the rest of the row (approved entries, or your own) through the
-- table-level SELECT; authenticated has no INSERT or UPDATE grant on the
-- column, so only the trigger writes it.

DROP POLICY IF EXISTS overlay_widget_library_entries_insert ON public.overlay_widget_library_entries;
CREATE POLICY overlay_widget_library_entries_insert ON public.overlay_widget_library_entries
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND EXISTS (
      SELECT 1 FROM public.overlay_widgets w
      WHERE w.id = overlay_widget_library_entries.widget_id AND w.user_id = (SELECT auth.uid())
    )
  );

-- One row per user per entry, so the install counter counts users.
-- Service-role only: RLS on, no policies; increment_widget_installs writes it.
CREATE TABLE IF NOT EXISTS public.overlay_widget_library_installs (
  entry_id uuid NOT NULL REFERENCES public.overlay_widget_library_entries (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, user_id)
);
CREATE INDEX IF NOT EXISTS overlay_widget_library_installs_user_id_idx
  ON public.overlay_widget_library_installs (user_id);
ALTER TABLE public.overlay_widget_library_installs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.overlay_widget_library_installs FROM anon, authenticated;

-- From the latest definition (20261104100000); now counts the caller once per entry.
CREATE OR REPLACE FUNCTION public.increment_widget_installs(entry_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ins AS (
    INSERT INTO public.overlay_widget_library_installs (entry_id, user_id)
    SELECT e.id, auth.uid()
    FROM public.overlay_widget_library_entries e
    WHERE e.id = increment_widget_installs.entry_id AND e.is_approved AND auth.uid() IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING overlay_widget_library_installs.entry_id
  )
  UPDATE public.overlay_widget_library_entries e
  SET installs = e.installs + 1
  WHERE e.id IN (SELECT ins.entry_id FROM ins);
$$;

REVOKE ALL ON FUNCTION public.increment_widget_installs(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.increment_widget_installs(uuid) TO authenticated, service_role;

RESET lock_timeout;
