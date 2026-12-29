-- "Last edited" of an overlay follows its elements. Most saves of the editor
-- only write overlay_items or overlay_item_groups, so the date on the overlay
-- stayed at the last rename or new size, and the list sorted by it.

-- As before, a change to the favourite flag alone is no edit. New is that an
-- update of nothing but updated_at counts, which is what the trigger below
-- sends. Never a date in the future.
CREATE OR REPLACE FUNCTION public.overlay_scenes_set_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'is_favourite' - 'updated_at') = (to_jsonb(OLD) - 'is_favourite' - 'updated_at') THEN
    NEW.updated_at = greatest(OLD.updated_at, least(NEW.updated_at, now()));
  ELSE
    NEW.updated_at = now();
  END IF;
  RETURN NEW;
END;
$$;

-- Security definer: owners can't write updated_at themselves. It touches only
-- the overlay of a row that the caller was allowed to write.
CREATE FUNCTION public.overlay_content_touches_scene() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- now() is the same for a whole save, so only its first row writes. When the
  -- overlay itself is being deleted there is nothing left to update.
  UPDATE public.overlay_scenes s
  SET updated_at = now()
  WHERE s.id = CASE TG_OP WHEN 'DELETE' THEN OLD.scene_id ELSE NEW.scene_id END
    AND s.updated_at < now();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.overlay_content_touches_scene() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER overlay_items_touch_scene
  AFTER INSERT OR UPDATE OR DELETE ON public.overlay_items
  FOR EACH ROW EXECUTE FUNCTION public.overlay_content_touches_scene();

CREATE TRIGGER overlay_item_groups_touch_scene
  AFTER INSERT OR UPDATE OR DELETE ON public.overlay_item_groups
  FOR EACH ROW EXECUTE FUNCTION public.overlay_content_touches_scene();
