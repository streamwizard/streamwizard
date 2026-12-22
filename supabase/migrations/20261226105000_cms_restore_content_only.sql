-- CMS: restoring a version brings back what was written, not how it was set up.
--
-- A restore also brought back the address, the canonical URL, "Hide from search
-- engines", featured, the pin and the comments switch of that time, and the next
-- publish put them live. They now stay as they are, unless the admin asks for
-- them by name in p_settings.
--
-- p_settings: any of slug, canonical_url, noindex, is_featured, pinned_rank,
-- comments_enabled. A slug another post is live at or scheduled for isn't
-- brought back: the draft keeps its own.
--
-- Returns what cms_save_draft returns, plus slug_taken_by: the title of that
-- other post, or null.
--
-- The old function has to go first: with a default for the new argument, a call
-- with the four old ones would fit both. Those calls restore content only.
DROP FUNCTION public.cms_restore_revision(uuid, uuid, integer, uuid);

CREATE FUNCTION public.cms_restore_revision(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_revision_id uuid,
  p_settings text[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_all_settings constant text[] := ARRAY['slug', 'canonical_url', 'noindex', 'is_featured', 'pinned_rank', 'comments_enabled'];
  v_type text;
  s jsonb;
  v_taken_by text;
BEGIN
  IF NOT (p_settings <@ v_all_settings) THEN
    RAISE EXCEPTION 'cms_invalid: unknown setting in %', p_settings;
  END IF;
  SELECT r.snapshot, c.type INTO s, v_type
    FROM public.cms_revisions r JOIN public.cms_content c ON c.id = r.content_id
    WHERE r.id = p_revision_id AND r.content_id = p_content_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  IF 'slug' = ANY (p_settings) THEN
    SELECT h.title INTO v_taken_by FROM (
      SELECT p.title FROM public.cms_content_published p
      WHERE p.type = v_type AND p.slug = s->>'slug' AND p.content_id <> p_content_id
      UNION ALL
      SELECT c.title FROM public.cms_content c
      WHERE c.type = v_type AND c.slug = s->>'slug' AND c.id <> p_content_id
        AND c.status = 'scheduled' AND c.deleted_at IS NULL
    ) h LIMIT 1;
    IF FOUND THEN
      p_settings := array_remove(p_settings, 'slug');
    END IF;
  END IF;

  -- The keys that aren't sent keep the value they have. The save checks the
  -- lock version, and leaves out what was deleted since.
  RETURN public.cms_save_draft(
    p_content_id,
    p_actor,
    p_expected_lock_version,
    s - 'id' - 'type' - 'sections' - 'author_ids' - 'category_ids' - 'tag_ids' - 'related_ids'
      - ARRAY(SELECT k FROM unnest(v_all_settings) k WHERE NOT (k = ANY (p_settings))),
    coalesce(s->'sections', '[]'::jsonb),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'author_ids', '[]')) x),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'category_ids', '[]')) x),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'tag_ids', '[]')) x),
    -- A post in the trash still exists, so the save would keep it.
    ARRAY(
      SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'related_ids', '[]')) x
      WHERE NOT EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = x::uuid AND c.deleted_at IS NOT NULL)
    ),
    'restore'
  ) || jsonb_build_object('slug_taken_by', v_taken_by);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_restore_revision(uuid, uuid, integer, uuid, text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_restore_revision(uuid, uuid, integer, uuid, text[]) TO service_role;
