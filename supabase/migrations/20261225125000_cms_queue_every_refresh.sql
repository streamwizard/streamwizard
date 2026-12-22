-- CMS: a post that goes on or off the site always gets its cache refresh.
--
-- web-admin and the scheduler tell the site to refresh after the database
-- change is saved. A restart in between lost that refresh, and the old page
-- stayed up until its cache ran out, up to an hour. The change and a row in
-- cms_revalidate_queue are now saved together. The row is due 30 seconds
-- later. The caller refreshes as before and deletes the row once the site
-- confirms. The retry job picks up the rows that are left.
--
-- The row holds what the post looked like before and after. The cache tags are
-- made from that in TypeScript (@repo/cms tagsForChange), so their names stay
-- in one place.

ALTER TABLE public.cms_revalidate_queue
  ADD COLUMN before jsonb,
  ADD COLUMN after jsonb,
  ALTER COLUMN tags SET DEFAULT '{}',
  DROP CONSTRAINT cms_revalidate_queue_tags_check,
  ADD CONSTRAINT cms_revalidate_queue_tags_check CHECK (
    cardinality(tags) <= 200 AND (cardinality(tags) > 0 OR before IS NOT NULL OR after IS NOT NULL)
  );

COMMENT ON COLUMN public.cms_revalidate_queue.before IS
  'The public footprint of the post before the change, with its slug. Null when it was not on the site.';
COMMENT ON COLUMN public.cms_revalidate_queue.after IS
  'The same after the change. Null when the post came off the site.';

-- Queues the refresh for one post and returns the row's id, or null when the
-- post was not on the site before or after.
CREATE FUNCTION public.cms_queue_refresh(p_before jsonb, p_after jsonb)
RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.cms_revalidate_queue (before, after, next_attempt_at)
  SELECT p_before, p_after, now() + interval '30 seconds'
  WHERE p_before IS NOT NULL OR p_after IS NOT NULL
  RETURNING id;
$$;

-- Rewritten from its definition in 20261223110000. New: the footprints have the
-- slug, and refresh_id is the queued refresh.
CREATE OR REPLACE FUNCTION public.cms_publish(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_minor_edit boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  prev cms_content_published;
  had_prev boolean;
  v_now timestamptz := now();
  v_author_ids uuid[];
  v_category_ids uuid[];
  v_tag_ids uuid[];
  v_related_ids uuid[];
  v_sections jsonb;
  v_body_text text;
  v_assets jsonb;
  v_updated_at timestamptz;
  v_lock integer;
  v_before jsonb;
  v_after jsonb;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);

  PERFORM cms_assert_publishable(c.id);

  SELECT coalesce(array_agg(author_id ORDER BY position, author_id), '{}') INTO v_author_ids
    FROM cms_content_authors WHERE content_id = c.id;
  SELECT coalesce(array_agg(category_id ORDER BY category_id), '{}') INTO v_category_ids
    FROM cms_content_categories WHERE content_id = c.id;
  SELECT coalesce(array_agg(tag_id ORDER BY tag_id), '{}') INTO v_tag_ids
    FROM cms_content_tags WHERE content_id = c.id;
  SELECT coalesce(array_agg(related_id ORDER BY position, related_id), '{}') INTO v_related_ids
    FROM cms_related_content WHERE content_id = c.id;

  -- Sections and their text (search covers the whole guide).
  IF c.type = 'guide' THEN
    SELECT
      coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'anchor', s.anchor, 'body', s.body) ORDER BY s.position), '[]'::jsonb),
      concat_ws(E'\n', c.body_text, string_agg(concat_ws(E'\n', s.title, s.body_text), E'\n' ORDER BY s.position))
    INTO v_sections, v_body_text
    FROM cms_guide_sections s WHERE s.content_id = c.id;
  ELSE
    v_sections := '[]'::jsonb;
    v_body_text := c.body_text;
  END IF;

  -- Every image on the page, resolved now so the public render is one read.
  SELECT coalesce(jsonb_object_agg(
      a.id::text,
      jsonb_build_object('key', a.key, 'width', a.width, 'height', a.height, 'mime_type', a.mime_type, 'alt', a.alt, 'decorative', a.is_decorative)
    ), '{}'::jsonb)
  INTO v_assets
  FROM cms_assets a
  WHERE a.status = 'ready'
    AND a.id IN (
      SELECT cms_jsonb_asset_ids(c.body)
      UNION SELECT x FROM cms_guide_sections s, LATERAL cms_jsonb_asset_ids(s.body) x WHERE s.content_id = c.id AND c.type = 'guide'
      UNION SELECT c.cover_asset_id
      UNION SELECT c.og_asset_id
    );

  SELECT * INTO prev FROM cms_content_published WHERE content_id = c.id FOR UPDATE;
  had_prev := FOUND;

  -- The old URL keeps working after a slug change.
  IF had_prev AND (prev.slug <> c.slug OR prev.type <> c.type) THEN
    INSERT INTO cms_slug_redirects (type, old_slug, content_id) VALUES (prev.type, prev.slug, c.id)
    ON CONFLICT (type, old_slug) DO UPDATE SET content_id = EXCLUDED.content_id, created_at = now();
  END IF;
  -- A live slug never redirects: if another post used to live here, its old
  -- URL now belongs to this one.
  DELETE FROM cms_slug_redirects WHERE type = c.type AND old_slug = c.slug;

  v_updated_at := CASE WHEN p_minor_edit AND had_prev THEN prev.content_updated_at ELSE v_now END;

  INSERT INTO cms_content_published (
    content_id, type, slug, title, excerpt, summary, cover, og_image, body, sections, toc, assets, body_text,
    word_count, reading_time_minutes, seo_title, seo_description, canonical_url, noindex,
    difficulty, estimated_minutes, prerequisites, challenge,
    author_ids, category_ids, tag_ids, related_ids, primary_category_id, is_featured, pinned_rank, comments_enabled,
    first_published_at, content_updated_at, snapshot_at
  ) VALUES (
    c.id, c.type, c.slug, c.title, c.excerpt, c.summary,
    CASE WHEN c.cover_asset_id IS NULL THEN NULL ELSE jsonb_build_object('asset_id', c.cover_asset_id) END,
    CASE WHEN c.og_asset_id IS NULL THEN NULL ELSE jsonb_build_object('asset_id', c.og_asset_id) END,
    c.body, v_sections, c.toc, v_assets, coalesce(v_body_text, ''),
    c.word_count, c.reading_time_minutes, c.seo_title, c.seo_description, c.canonical_url, c.noindex,
    c.difficulty, c.estimated_minutes, c.prerequisites, c.challenge,
    v_author_ids, v_category_ids, v_tag_ids, v_related_ids, c.primary_category_id, c.is_featured, c.pinned_rank, c.comments_enabled,
    coalesce(c.first_published_at, v_now), v_updated_at, v_now
  )
  ON CONFLICT (content_id) DO UPDATE SET
    type = EXCLUDED.type, slug = EXCLUDED.slug, title = EXCLUDED.title, excerpt = EXCLUDED.excerpt,
    summary = EXCLUDED.summary, cover = EXCLUDED.cover, og_image = EXCLUDED.og_image, body = EXCLUDED.body,
    sections = EXCLUDED.sections, toc = EXCLUDED.toc, assets = EXCLUDED.assets, body_text = EXCLUDED.body_text,
    word_count = EXCLUDED.word_count, reading_time_minutes = EXCLUDED.reading_time_minutes,
    seo_title = EXCLUDED.seo_title, seo_description = EXCLUDED.seo_description,
    canonical_url = EXCLUDED.canonical_url, noindex = EXCLUDED.noindex, difficulty = EXCLUDED.difficulty,
    estimated_minutes = EXCLUDED.estimated_minutes, prerequisites = EXCLUDED.prerequisites,
    challenge = EXCLUDED.challenge,
    author_ids = EXCLUDED.author_ids, category_ids = EXCLUDED.category_ids, tag_ids = EXCLUDED.tag_ids,
    related_ids = EXCLUDED.related_ids, primary_category_id = EXCLUDED.primary_category_id,
    is_featured = EXCLUDED.is_featured, pinned_rank = EXCLUDED.pinned_rank,
    comments_enabled = EXCLUDED.comments_enabled, first_published_at = EXCLUDED.first_published_at,
    content_updated_at = EXCLUDED.content_updated_at, snapshot_at = EXCLUDED.snapshot_at;

  UPDATE cms_content SET
    status = 'published',
    publish_at = NULL,
    scheduled_by = NULL,
    schedule_error = NULL,
    first_published_at = coalesce(first_published_at, v_now),
    content_updated_at = v_updated_at,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  INSERT INTO cms_revisions (content_id, kind, snapshot, created_by)
  VALUES (c.id, 'publish', cms_content_snapshot(c.id), p_actor);

  IF had_prev THEN
    v_before := cms_published_footprint(prev) || jsonb_build_object('slug', prev.slug);
  END IF;
  v_after := jsonb_build_object(
    'id', c.id, 'type', c.type, 'slug', c.slug,
    'category_ids', to_jsonb(v_category_ids), 'tag_ids', to_jsonb(v_tag_ids), 'author_ids', to_jsonb(v_author_ids)
  );

  RETURN jsonb_build_object(
    'before', v_before,
    'after', v_after,
    'lock_version', v_lock,
    'first_publish', c.first_published_at IS NULL,
    'refresh_id', cms_queue_refresh(v_before, v_after)
  );
END;
$$;

-- Rewritten from its definition in 20261014120200, with the same two additions.
CREATE OR REPLACE FUNCTION public.cms_unpublish(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_to_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  prev cms_content_published;
  v_lock integer;
  v_before jsonb;
BEGIN
  IF p_to_status NOT IN ('draft', 'archived') THEN
    RAISE EXCEPTION 'cms_invalid: unpublish goes to draft or archived, not %', p_to_status;
  END IF;
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  IF c.status <> 'published' THEN
    RAISE EXCEPTION 'cms_invalid: a % post is not on the site', c.status;
  END IF;

  DELETE FROM cms_content_published WHERE content_id = c.id RETURNING * INTO prev;

  UPDATE cms_content SET
    status = p_to_status,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  IF prev.content_id IS NOT NULL THEN
    v_before := cms_published_footprint(prev) || jsonb_build_object('slug', prev.slug);
  END IF;

  RETURN jsonb_build_object(
    'before', v_before,
    'lock_version', v_lock,
    'refresh_id', cms_queue_refresh(v_before, NULL)
  );
END;
$$;

-- Rewritten from its definition in 20261223170000, with the same two additions.
CREATE OR REPLACE FUNCTION public.cms_trash(p_content_id uuid, p_actor uuid, p_expected_lock_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  prev cms_content_published;
  v_before jsonb;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);

  DELETE FROM cms_content_published WHERE content_id = c.id RETURNING * INTO prev;

  UPDATE cms_content SET
    status = 'draft',
    publish_at = NULL,
    scheduled_by = NULL,
    schedule_error = NULL,
    deleted_at = now(),
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id;

  UPDATE cms_preview_tokens SET revoked_at = now() WHERE content_id = c.id AND revoked_at IS NULL;

  IF prev.content_id IS NOT NULL THEN
    v_before := cms_published_footprint(prev) || jsonb_build_object('slug', prev.slug);
  END IF;

  RETURN jsonb_build_object('before', v_before, 'refresh_id', cms_queue_refresh(v_before, NULL));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_queue_refresh(jsonb, jsonb) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_unpublish(uuid, uuid, integer, text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_trash(uuid, uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_queue_refresh(jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_unpublish(uuid, uuid, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_trash(uuid, uuid, integer) TO service_role;
