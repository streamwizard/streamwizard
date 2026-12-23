-- CMS: plan an update to a live post (SW-716).
--
-- Only a first publish could be scheduled. Now a live post can have one planned
-- update: a stored version of the post, and the time it goes live.
--
-- The version is a row in cms_revisions, the history there already was, of a
-- new kind 'planned'. cms_content.planned_revision_id points at it, and
-- publish_at and scheduled_by say when and who, like they do for a scheduled
-- post. The post stays 'published'. Nothing that is saved to the draft later
-- reaches the version.
--
-- This file: the columns, and publishing from a stored version instead of only
-- from the draft. The next one plans, moves, cancels and finishes updates, and the
-- one after that has what else is involved.

ALTER TABLE public.cms_revisions DROP CONSTRAINT IF EXISTS cms_revisions_kind_check;
ALTER TABLE public.cms_revisions
  ADD CONSTRAINT cms_revisions_kind_check
    CHECK (kind IN ('autosave', 'manual', 'publish', 'restore', 'conflict', 'planned'));

-- NO ACTION: a version that is going live can't be deleted. Deleting the post
-- itself still takes both.
ALTER TABLE public.cms_content
  ADD COLUMN planned_revision_id uuid REFERENCES public.cms_revisions(id) ON DELETE NO ACTION,
  ADD CONSTRAINT cms_content_planned_check
    CHECK (planned_revision_id IS NULL OR (status = 'published' AND publish_at IS NOT NULL));

-- Rewritten from its definition in 20261227200000. The only change: a version
-- of the text doesn't say which version is planned.
CREATE OR REPLACE FUNCTION public.cms_content_snapshot(p_content_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT to_jsonb(c)
      - 'status' - 'publish_at' - 'scheduled_by' - 'schedule_error' - 'first_published_at'
      - 'content_updated_at' - 'lock_version' - 'revalidate_tags' - 'created_by' - 'updated_by'
      - 'created_at' - 'updated_at' - 'deleted_at' - 'review_state'
      - 'draft_saved_at' - 'draft_saved_by'
      - 'reviewed_by' - 'reviewed_at'
      - 'body_asset_ids' - 'planned_revision_id'
      - 'content_version' - 'last_save_editor' - 'last_save_number'
    || jsonb_build_object(
      'sections', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'anchor', s.anchor, 'body', s.body, 'body_text', s.body_text) ORDER BY s.position)
        FROM cms_guide_sections s WHERE s.content_id = c.id
      ), '[]'::jsonb),
      'author_ids', coalesce((SELECT jsonb_agg(a.author_id ORDER BY a.position, a.author_id) FROM cms_content_authors a WHERE a.content_id = c.id), '[]'::jsonb),
      'category_ids', coalesce((SELECT jsonb_agg(x.category_id ORDER BY x.category_id) FROM cms_content_categories x WHERE x.content_id = c.id), '[]'::jsonb),
      'tag_ids', coalesce((SELECT jsonb_agg(x.tag_id ORDER BY x.tag_id) FROM cms_content_tags x WHERE x.content_id = c.id), '[]'::jsonb),
      'related_ids', coalesce((SELECT jsonb_agg(x.related_id ORDER BY x.position, x.related_id) FROM cms_related_content x WHERE x.content_id = c.id), '[]'::jsonb)
    )
  FROM cms_content c
  WHERE c.id = p_content_id;
$$;

-- The uuids in a stored list, in their order. Empty for null.
CREATE FUNCTION public.cms_jsonb_uuids(p_ids jsonb)
RETURNS uuid[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT ARRAY(SELECT x.id::uuid FROM jsonb_array_elements_text(coalesce(p_ids, '[]'::jsonb)) WITH ORDINALITY AS x(id, n) ORDER BY x.n);
$$;

-- The posts that aren't live at this address yet but will be: scheduled ones,
-- and live ones with a planned update that moves them there.
CREATE FUNCTION public.cms_slug_claims(p_type text, p_slug text)
RETURNS TABLE (content_id uuid, title text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT c.id, c.title FROM public.cms_content c
  WHERE c.type = p_type AND c.slug = p_slug AND c.status = 'scheduled' AND c.deleted_at IS NULL
  UNION ALL
  SELECT c.id, r.snapshot->>'title' FROM public.cms_content c
  JOIN public.cms_revisions r ON r.id = c.planned_revision_id
  WHERE c.type = p_type AND r.snapshot->>'slug' = p_slug;
$$;

-- Everything a version of a post needs before it can go live, now or later.
-- Raises "cms_invalid: <reason>" for the first thing that is wrong. The limits
-- are the ones web-admin shows. p_slug_is_claimed: the version is scheduled
-- already, so another claim on its address doesn't stop it, only a live post.
-- Taken from cms_assert_publishable in 20261223110000, which read the draft.
CREATE FUNCTION public.cms_assert_version_publishable(
  p_content_id uuid,
  p_version jsonb,
  p_slug_is_claimed boolean
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  v_sections jsonb := coalesce(p_version->'sections', '[]'::jsonb);
  v_label text;
  v_length integer;
  v_limit integer;
  v_holder text;
BEGIN
  SELECT * INTO c FROM cms_content WHERE id = p_content_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  c := jsonb_populate_record(c, p_version);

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
    IF jsonb_array_length(v_sections) > 50 THEN
      RAISE EXCEPTION 'cms_invalid: a guide can have up to 50 sections';
    END IF;
    SELECT s.n INTO v_length FROM jsonb_array_elements(v_sections) WITH ORDINALITY AS s(value, n)
      WHERE char_length(s.value->>'title') > 200 ORDER BY s.n LIMIT 1;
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

  IF jsonb_array_length(coalesce(p_version->'author_ids', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'cms_invalid: at least one author is required';
  END IF;

  -- One live post per slug. A scheduled post and a planned update have claimed
  -- theirs too, unless this post is already live there or has a claim itself:
  -- scheduled posts can be renamed freely, so the first to go live gets it.
  SELECT p.title INTO v_holder FROM cms_content_published p
    WHERE p.type = c.type AND p.slug = c.slug AND p.content_id <> c.id;
  IF NOT FOUND AND NOT p_slug_is_claimed AND NOT EXISTS (
    SELECT 1 FROM cms_content_published p WHERE p.content_id = c.id AND p.type = c.type AND p.slug = c.slug
  ) THEN
    SELECT h.title INTO v_holder FROM cms_slug_claims(c.type, c.slug) h WHERE h.content_id <> c.id LIMIT 1;
  END IF;
  IF FOUND THEN
    RAISE EXCEPTION 'cms_invalid: the slug is already used by "%"', left(coalesce(nullif(btrim(v_holder), ''), 'Untitled'), 80);
  END IF;
END;
$$;

-- The same for the draft, as before.
CREATE OR REPLACE FUNCTION public.cms_assert_publishable(p_content_id uuid)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  SELECT cms_assert_version_publishable(c.id, cms_content_snapshot(c.id), c.status = 'scheduled')
  FROM cms_content c WHERE c.id = p_content_id;
$$;

-- Puts a version of a post on the site. The caller has locked the post, checked
-- the version and stored it. Taken from cms_publish in 20261227160000, which
-- read everything from the draft.
--
-- p_version_at: when the version was the draft. What was saved to the draft
-- after that is an unpublished change.
CREATE FUNCTION public.cms_put_live(
  c cms_content,
  p_actor uuid,
  p_version jsonb,
  p_version_at timestamptz,
  p_minor_edit boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  prev cms_content_published;
  live cms_content_published;
  had_prev boolean;
  v_now timestamptz := now();
  v_first_published_at timestamptz;
  v_sections jsonb;
  v_body_text text;
  v_assets jsonb;
  v_updated_at timestamptz;
  v_lock integer;
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_first_published_at := c.first_published_at;
  c := jsonb_populate_record(c, p_version);

  -- Sections and their text (search covers the whole guide).
  IF c.type = 'guide' THEN
    SELECT
      coalesce(jsonb_agg(s.value - 'body_text' ORDER BY s.n), '[]'::jsonb),
      concat_ws(E'\n', c.body_text, string_agg(concat_ws(E'\n', s.value->>'title', s.value->>'body_text'), E'\n' ORDER BY s.n))
    INTO v_sections, v_body_text
    FROM jsonb_array_elements(p_version->'sections') WITH ORDINALITY AS s(value, n);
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
      UNION SELECT cms_jsonb_asset_ids(v_sections)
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
    cms_jsonb_uuids(p_version->'author_ids'), cms_jsonb_uuids(p_version->'category_ids'),
    cms_jsonb_uuids(p_version->'tag_ids'), cms_jsonb_uuids(p_version->'related_ids'), c.primary_category_id, c.is_featured, c.pinned_rank, c.comments_enabled,
    coalesce(v_first_published_at, v_now), v_updated_at, p_version_at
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
    content_updated_at = EXCLUDED.content_updated_at, snapshot_at = EXCLUDED.snapshot_at
  RETURNING * INTO live;

  UPDATE cms_content SET
    status = 'published',
    publish_at = NULL,
    scheduled_by = NULL,
    schedule_error = NULL,
    planned_revision_id = NULL,
    first_published_at = coalesce(first_published_at, v_now),
    content_updated_at = v_updated_at,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  IF had_prev THEN
    v_before := cms_published_footprint(prev) || jsonb_build_object('slug', prev.slug);
  END IF;
  v_after := cms_published_footprint(live) || jsonb_build_object('slug', live.slug);

  RETURN jsonb_build_object(
    'before', v_before,
    'after', v_after,
    'lock_version', v_lock,
    'first_publish', v_first_published_at IS NULL,
    'refresh_id', cms_queue_refresh(v_before, v_after)
  );
END;
$$;

-- Rewritten from its definition in 20261227160000: the draft as it is now goes
-- live. New: it takes the place of an update that was planned, which would
-- otherwise put an older version back later. That version stays in the history.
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
  v_version jsonb;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  v_version := cms_content_snapshot(c.id);
  PERFORM cms_assert_version_publishable(c.id, v_version, c.status = 'scheduled');

  INSERT INTO cms_revisions (content_id, kind, snapshot, created_by) VALUES (c.id, 'publish', v_version, p_actor);
  RETURN cms_put_live(c, p_actor, v_version, now(), p_minor_edit);
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.cms_jsonb_uuids(jsonb),
  public.cms_slug_claims(text, text),
  public.cms_assert_version_publishable(uuid, jsonb, boolean),
  public.cms_put_live(public.cms_content, uuid, jsonb, timestamptz, boolean)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.cms_jsonb_uuids(jsonb),
  public.cms_slug_claims(text, text),
  public.cms_assert_version_publishable(uuid, jsonb, boolean),
  public.cms_put_live(public.cms_content, uuid, jsonb, timestamptz, boolean)
TO service_role;
