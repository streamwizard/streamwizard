-- CMS: duplicate a post. SW-690.
--
-- Copies the working copy of a post, guide or challenge into a new draft, in
-- one transaction. The live copy (cms_content_published) isn't read or
-- written, so a duplicate of a live or scheduled post is only a draft.
--
-- Copied: type, excerpt, summary, cover, body and what is worked out from it
-- (body_text, toc, word count, reading time, challenge), SEO title and
-- description, social image, main category, difficulty, minutes and
-- prerequisites, plus the sections (with new ids), authors, categories, tags
-- and related posts. Images are shared, not copied: both posts point at the
-- same one in Media.
--
-- Left at a new post's value, because it belongs to the original only: address,
-- canonical URL, noindex, featured, pin, the comments switch, status, schedule,
-- publish dates, review state, comments, versions, redirects and preview links.
--
-- A new column on cms_content isn't copied by itself: the pgTAP test
-- (cms_duplicate.test.sql) fails until it is on one of the two lists.

CREATE FUNCTION public.cms_duplicate(p_content_id uuid, p_actor uuid, p_title text, p_slug text)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_content;
  v_id uuid;
BEGIN
  -- Categories before the post, in the order cms_save_draft and deleting a
  -- category take them, so none of them waits for the other.
  PERFORM 1 FROM public.cms_categories
    WHERE id IN (SELECT category_id FROM public.cms_content_categories WHERE content_id = p_content_id)
    ORDER BY id FOR KEY SHARE;

  -- A save of the original waits, so its text and sections are from the same
  -- moment. SHARE: two posts that are each other's related post can still be
  -- duplicated at once.
  SELECT * INTO c FROM public.cms_content WHERE id = p_content_id AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  INSERT INTO public.cms_content (
    type, title, slug, excerpt, summary, cover_asset_id,
    body, body_text, toc, word_count, reading_time_minutes, challenge,
    seo_title, seo_description, og_asset_id, primary_category_id,
    difficulty, estimated_minutes, prerequisites,
    created_by, updated_by, draft_saved_at, draft_saved_by
  ) VALUES (
    c.type, p_title, p_slug, c.excerpt, c.summary, c.cover_asset_id,
    c.body, c.body_text, c.toc, c.word_count, c.reading_time_minutes, c.challenge,
    c.seo_title, c.seo_description, c.og_asset_id, c.primary_category_id,
    c.difficulty, c.estimated_minutes, c.prerequisites,
    p_actor, p_actor, now(), p_actor
  )
  RETURNING id INTO v_id;

  -- Anchors only have to be unique within one post, so the links in the text
  -- to its own sections keep working in the copy.
  INSERT INTO public.cms_guide_sections (content_id, position, title, anchor, body, body_text)
  SELECT v_id, s.position, s.title, s.anchor, s.body, s.body_text
  FROM public.cms_guide_sections s WHERE s.content_id = c.id;

  -- What a new post can't pick is left out: a deleted author here, a post in
  -- the trash below. The original keeps both.
  INSERT INTO public.cms_content_authors (content_id, author_id, position)
  SELECT v_id, a.id, x.position
  FROM public.cms_content_authors x JOIN public.cms_authors a ON a.id = x.author_id
  WHERE x.content_id = c.id AND a.deleted_at IS NULL;

  -- KEY SHARE: one that is being deleted right now is skipped, not an error.
  INSERT INTO public.cms_content_categories (content_id, category_id)
  SELECT v_id, k.id FROM public.cms_content_categories x JOIN public.cms_categories k ON k.id = x.category_id
  WHERE x.content_id = c.id FOR KEY SHARE OF k;

  INSERT INTO public.cms_content_tags (content_id, tag_id)
  SELECT v_id, t.id FROM public.cms_content_tags x JOIN public.cms_tags t ON t.id = x.tag_id
  WHERE x.content_id = c.id ORDER BY t.id FOR KEY SHARE OF t;

  INSERT INTO public.cms_related_content (content_id, related_id, position)
  SELECT v_id, x.related_id, x.position
  FROM public.cms_related_content x JOIN public.cms_content r ON r.id = x.related_id
  WHERE x.content_id = c.id AND r.deleted_at IS NULL;

  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_duplicate(uuid, uuid, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_duplicate(uuid, uuid, text, text) TO service_role;
