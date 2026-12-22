-- CMS: when two people change the same part of a post, both texts are kept.
--
-- One of them has to choose which text the draft goes on with. Before that
-- choice does anything, both sides go into the history, so the one that isn't
-- picked can always be found and restored. They get a kind of their own,
-- 'conflict', shown as "Kept from a conflict".
ALTER TABLE public.cms_revisions DROP CONSTRAINT IF EXISTS cms_revisions_kind_check;
ALTER TABLE public.cms_revisions
  ADD CONSTRAINT cms_revisions_kind_check CHECK (kind IN ('autosave', 'manual', 'publish', 'restore', 'conflict'));

-- Stores the draft as it is now and the text sent along, which the post itself
-- never had. The draft doesn't change, and neither does any version number.
--
-- p_expected_content_version: the version of the draft the person compared
-- their text with. Another one is a conflict, and nothing is stored: they
-- haven't seen that text yet. Null stores both without asking, for a text that
-- is put away for good.
-- The other arguments are what cms_save_draft takes.
--
-- Safe to call again when the answer got lost: a side that is kept already
-- isn't stored twice.
CREATE FUNCTION public.cms_keep_both(
  p_content_id uuid,
  p_actor uuid,
  p_expected_content_version integer,
  p_fields jsonb,
  p_sections jsonb DEFAULT NULL,
  p_author_ids uuid[] DEFAULT NULL,
  p_category_ids uuid[] DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL,
  p_related_ids uuid[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_content;
  v_draft jsonb;
  v_row jsonb;
  v_sent jsonb;
  v_last_at timestamptz;
BEGIN
  c := public.cms_lock_content(p_content_id, NULL);
  IF p_expected_content_version <> c.content_version THEN
    RAISE EXCEPTION 'cms_conflict';
  END IF;

  v_draft := public.cms_content_snapshot(c.id);
  -- The same shape as a snapshot, so restoring and comparing work on it too.
  -- What wasn't sent is as it is in the draft. Read into a row first: that
  -- gives every field the type its column has.
  v_row := to_jsonb(jsonb_populate_record(c, p_fields));
  v_sent := v_draft
    || coalesce((
      SELECT jsonb_object_agg(f.key, v_row -> f.key) FROM jsonb_object_keys(p_fields) AS f(key)
      WHERE v_draft ? f.key AND f.key NOT IN ('id', 'type')
    ), '{}')
    || CASE WHEN p_sections IS NULL THEN '{}' ELSE jsonb_build_object('sections', p_sections) END
    || CASE WHEN p_author_ids IS NULL THEN '{}' ELSE jsonb_build_object('author_ids', p_author_ids) END
    || CASE WHEN p_category_ids IS NULL THEN '{}' ELSE
      jsonb_build_object('category_ids', ARRAY(SELECT DISTINCT x FROM unnest(p_category_ids) x ORDER BY x)) END
    || CASE WHEN p_tag_ids IS NULL THEN '{}' ELSE
      jsonb_build_object('tag_ids', ARRAY(SELECT DISTINCT x FROM unnest(p_tag_ids) x ORDER BY x)) END
    || CASE WHEN p_related_ids IS NULL THEN '{}' ELSE jsonb_build_object('related_ids', p_related_ids) END;

  SELECT max(r.created_at) INTO v_last_at FROM public.cms_revisions r WHERE r.content_id = c.id;

  -- The draft first, dated when it was written, unless the newest version holds
  -- it. A post nobody has saved yet has nothing worth keeping.
  IF c.draft_saved_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cms_revisions r
    WHERE r.content_id = c.id AND (r.kind = 'conflict' OR r.created_at = v_last_at) AND r.snapshot = v_draft
  ) THEN
    v_last_at := greatest(c.draft_saved_at, v_last_at + interval '1 microsecond');
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'conflict', v_draft, c.draft_saved_by, v_last_at);
  END IF;

  IF v_sent <> v_draft AND NOT EXISTS (
    SELECT 1 FROM public.cms_revisions r WHERE r.content_id = c.id AND r.kind = 'conflict' AND r.snapshot = v_sent
  ) THEN
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'conflict', v_sent, p_actor, greatest(clock_timestamp(), v_last_at + interval '1 microsecond'));
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_keep_both(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_keep_both(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[]) TO service_role;
