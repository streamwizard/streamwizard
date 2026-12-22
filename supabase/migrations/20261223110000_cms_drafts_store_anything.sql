-- CMS: a draft can store anything, only publishing is strict.
--
-- The slug, canonical URL and length checks on the working copy refused the
-- whole save, so a half-typed slug also kept the text from being saved. They
-- move into cms_assert_publishable, which cms_publish and cms_schedule call.
-- The rules themselves stay the same. The unique slug index goes in the next
-- migration; cms_content_published keeps its own.

ALTER TABLE public.cms_content
  DROP CONSTRAINT cms_content_slug_check,
  DROP CONSTRAINT cms_content_title_check,
  DROP CONSTRAINT cms_content_excerpt_check,
  DROP CONSTRAINT cms_content_summary_check,
  DROP CONSTRAINT cms_content_seo_title_check,
  DROP CONSTRAINT cms_content_seo_description_check,
  DROP CONSTRAINT cms_content_canonical_check,
  -- Far above anything typed by hand: it only keeps a field from being used
  -- as storage. greatest() skips nulls.
  ADD CONSTRAINT cms_content_field_size_check CHECK (
    greatest(
      char_length(title), char_length(slug), char_length(excerpt), char_length(summary),
      char_length(seo_title), char_length(seo_description), char_length(canonical_url)
    ) <= 10000
  );
ALTER TABLE public.cms_guide_sections
  DROP CONSTRAINT cms_guide_sections_title_check,
  ADD CONSTRAINT cms_guide_sections_title_size_check CHECK (char_length(title) <= 10000);

-- Everything a post needs before it can go live, now or later. Raises
-- "cms_invalid: <reason>" for the first thing that is wrong. The limits are
-- the ones web-admin shows (LIMITS in lib/cms/draft.ts).
CREATE OR REPLACE FUNCTION public.cms_assert_publishable(p_content_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  v_live_slug text;
  v_label text;
  v_length integer;
  v_limit integer;
  v_holder text;
BEGIN
  SELECT * INTO c FROM cms_content WHERE id = p_content_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  IF btrim(c.title) = '' THEN
    RAISE EXCEPTION 'cms_invalid: a title is required';
  END IF;
  IF NOT cms_is_valid_slug(c.slug) THEN
    RAISE EXCEPTION 'cms_invalid: the slug needs lowercase letters, numbers and single dashes';
  END IF;
  IF c.canonical_url !~ '^https://[^\s]+$' THEN
    RAISE EXCEPTION 'cms_invalid: the canonical URL has to start with https://';
  END IF;

  SELECT f.label, char_length(f.value), f.max INTO v_label, v_length, v_limit
  FROM (VALUES
    ('title', c.title, 200),
    ('excerpt', c.excerpt, 300),
    ('summary', c.summary, 400),
    ('SEO title', c.seo_title, 120),
    ('meta description', c.seo_description, 300)
  ) AS f(label, value, max)
  WHERE char_length(f.value) > f.max
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'cms_invalid: the % is too long (% of % characters)', v_label, v_length, v_limit;
  END IF;

  IF c.type = 'guide' THEN
    IF (SELECT count(*) FROM cms_guide_sections WHERE content_id = c.id) > 50 THEN
      RAISE EXCEPTION 'cms_invalid: a guide can have up to 50 sections';
    END IF;
    SELECT s.position + 1 INTO v_length FROM cms_guide_sections s
      WHERE s.content_id = c.id AND char_length(s.title) > 200 ORDER BY s.position LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'cms_invalid: the title of section % is too long (the limit is 200 characters)', v_length;
    END IF;
    IF jsonb_array_length(c.prerequisites) > 20 THEN
      RAISE EXCEPTION 'cms_invalid: a guide can have up to 20 prerequisites';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(c.prerequisites) p WHERE char_length(p->>'text') > 200) THEN
      RAISE EXCEPTION 'cms_invalid: a prerequisite is too long (the limit is 200 characters)';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM cms_content_authors WHERE content_id = c.id) THEN
    RAISE EXCEPTION 'cms_invalid: at least one author is required';
  END IF;

  -- One live post per slug. A scheduled post has claimed its slug too, unless
  -- this one is already live there or is a scheduled post itself: drafts and
  -- scheduled posts can be renamed freely, so the first to go live gets it.
  SELECT slug INTO v_live_slug FROM cms_content_published WHERE content_id = c.id AND type = c.type;
  SELECT h.title INTO v_holder FROM (
    SELECT p.title FROM cms_content_published p
    WHERE p.type = c.type AND p.slug = c.slug AND p.content_id <> c.id
    UNION ALL
    SELECT s.title FROM cms_content s
    WHERE s.type = c.type AND s.slug = c.slug AND s.id <> c.id
      AND s.status = 'scheduled' AND s.deleted_at IS NULL
      AND c.status <> 'scheduled' AND v_live_slug IS DISTINCT FROM c.slug
  ) h LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'cms_invalid: the slug is already used by "%"', left(coalesce(nullif(btrim(v_holder), ''), 'Untitled'), 80);
  END IF;
END;
$$;

-- Rewritten from its definition in 20261222141500: the title and author checks
-- moved to cms_assert_publishable. Nothing else in it changes.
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

  RETURN jsonb_build_object(
    'before', CASE WHEN had_prev THEN cms_published_footprint(prev) ELSE NULL END,
    'after', jsonb_build_object(
      'id', c.id, 'type', c.type,
      'category_ids', to_jsonb(v_category_ids), 'tag_ids', to_jsonb(v_tag_ids), 'author_ids', to_jsonb(v_author_ids)
    ),
    'lock_version', v_lock,
    'first_publish', c.first_published_at IS NULL
  );
END;
$$;

-- Rewritten from its definition in 20261014120400, with the same assertion. A
-- post that can't go live isn't scheduled, like web-admin already refuses.
CREATE OR REPLACE FUNCTION public.cms_schedule(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_publish_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  v_lock integer;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  IF c.status NOT IN ('draft', 'scheduled') THEN
    RAISE EXCEPTION 'cms_invalid: a % post can''t be scheduled', c.status;
  END IF;
  IF p_publish_at IS NULL OR p_publish_at <= now() THEN
    RAISE EXCEPTION 'cms_invalid: the publish time has to be in the future';
  END IF;
  PERFORM cms_assert_publishable(c.id);

  UPDATE cms_content SET
    status = 'scheduled',
    publish_at = p_publish_at,
    scheduled_by = p_actor,
    schedule_error = NULL,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  RETURN jsonb_build_object('lock_version', v_lock, 'publish_at', p_publish_at);
END;
$$;

-- CREATE OR REPLACE keeps the grants from the original migrations; restated
-- so this file reads on its own.
REVOKE EXECUTE ON FUNCTION public.cms_assert_publishable(uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_schedule(uuid, uuid, integer, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_assert_publishable(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_schedule(uuid, uuid, integer, timestamptz) TO service_role;
