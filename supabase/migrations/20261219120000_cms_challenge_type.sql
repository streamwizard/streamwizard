-- CMS: Minecraft challenges, a third content type next to blog posts and
-- guides. Public at /minecraft-challenges/<slug>.
--
-- A challenge is a normal post (title, body, cover, credits, SEO, drafts,
-- scheduling, revisions) plus a few challenge-only fields, kept together in
-- one jsonb column, `challenge`:
--
--   { release_slug, loader, minecraft_version, links: { modrinth, hangar,
--     curseforge }, video: { provider, id } | null,
--     gallery: [{ asset_id }], install_notes }
--
-- web-admin validates the shape (@repo/cms challenge.ts) before saving; the
-- public site parses it back and drops what it doesn't recognise. Gallery
-- images use `asset_id`, which cms_jsonb_asset_ids already finds, so revisions
-- and the asset clean-up pick them up the same way as covers.
--
-- cms_save_draft, cms_publish and cms_unreferenced_assets are rewritten from
-- their definitions in 20261014120300 and 20261014120200, with the challenge
-- column added. Nothing else in them changes.

ALTER TABLE public.cms_content DROP CONSTRAINT cms_content_type_check;
ALTER TABLE public.cms_content ADD CONSTRAINT cms_content_type_check CHECK (type IN ('blog', 'guide', 'challenge'));

ALTER TABLE public.cms_content_published DROP CONSTRAINT cms_content_published_type_check;
ALTER TABLE public.cms_content_published
  ADD CONSTRAINT cms_content_published_type_check CHECK (type IN ('blog', 'guide', 'challenge'));

ALTER TABLE public.cms_slug_redirects DROP CONSTRAINT cms_slug_redirects_type_check;
ALTER TABLE public.cms_slug_redirects ADD CONSTRAINT cms_slug_redirects_type_check CHECK (type IN ('blog', 'guide', 'challenge'));

ALTER TABLE public.cms_content ADD COLUMN challenge jsonb;
ALTER TABLE public.cms_content ADD CONSTRAINT cms_content_challenge_check CHECK (jsonb_typeof(challenge) = 'object');
-- Only challenges have challenge fields, and every challenge has them.
ALTER TABLE public.cms_content ADD CONSTRAINT cms_content_challenge_fields_check CHECK (
  (type = 'challenge') = (challenge IS NOT NULL)
);

ALTER TABLE public.cms_content_published ADD COLUMN challenge jsonb;

-- Saving --------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cms_save_draft(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_fields jsonb,
  p_sections jsonb DEFAULT NULL,
  p_author_ids uuid[] DEFAULT NULL,
  p_category_ids uuid[] DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL,
  p_related_ids uuid[] DEFAULT NULL,
  p_revision text DEFAULT 'autosave'
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  r cms_content;
  v_lock integer;
  v_updated_at timestamptz;
  v_section jsonb;
  v_keep uuid[] := '{}';
  v_id uuid;
BEGIN
  IF p_revision NOT IN ('autosave', 'manual', 'none') THEN
    RAISE EXCEPTION 'cms_invalid: unknown revision kind %', p_revision;
  END IF;
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  r := jsonb_populate_record(c, coalesce(p_fields, '{}'::jsonb));

  IF c.type <> 'guide' AND p_sections IS NOT NULL AND jsonb_array_length(p_sections) > 0 THEN
    RAISE EXCEPTION 'cms_invalid: only guides have sections';
  END IF;

  UPDATE cms_content SET
    title = r.title,
    slug = r.slug,
    excerpt = r.excerpt,
    summary = r.summary,
    cover_asset_id = r.cover_asset_id,
    body = r.body,
    body_text = r.body_text,
    toc = r.toc,
    word_count = r.word_count,
    reading_time_minutes = r.reading_time_minutes,
    seo_title = r.seo_title,
    seo_description = r.seo_description,
    og_asset_id = r.og_asset_id,
    canonical_url = r.canonical_url,
    noindex = r.noindex,
    primary_category_id = r.primary_category_id,
    is_featured = r.is_featured,
    pinned_rank = r.pinned_rank,
    comments_enabled = r.comments_enabled,
    difficulty = r.difficulty,
    estimated_minutes = r.estimated_minutes,
    prerequisites = r.prerequisites,
    challenge = r.challenge,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version, updated_at INTO v_lock, v_updated_at;

  IF p_sections IS NOT NULL THEN
    -- Positions and anchors are deferred-unique, so a reorder can swap them.
    FOR v_section IN SELECT value FROM jsonb_array_elements(p_sections) WITH ORDINALITY AS s(value, n) ORDER BY n LOOP
      v_id := coalesce(nullif(v_section->>'id', '')::uuid, gen_random_uuid());
      INSERT INTO cms_guide_sections AS gs (id, content_id, position, title, anchor, body, body_text)
      VALUES (
        v_id, c.id, cardinality(v_keep),
        coalesce(v_section->>'title', ''), v_section->>'anchor',
        coalesce(v_section->'body', '{"type": "doc", "content": []}'::jsonb), coalesce(v_section->>'body_text', '')
      )
      ON CONFLICT (id) DO UPDATE SET
        position = EXCLUDED.position, title = EXCLUDED.title, anchor = EXCLUDED.anchor,
        body = EXCLUDED.body, body_text = EXCLUDED.body_text
      WHERE gs.content_id = c.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'cms_invalid: section % belongs to another post', v_id;
      END IF;
      v_keep := v_keep || v_id;
    END LOOP;
    DELETE FROM cms_guide_sections WHERE content_id = c.id AND NOT (id = ANY (v_keep));
  END IF;

  IF p_author_ids IS NOT NULL THEN
    DELETE FROM cms_content_authors WHERE content_id = c.id;
    INSERT INTO cms_content_authors (content_id, author_id, position)
    SELECT c.id, a.id, (a.n - 1)::smallint FROM unnest(p_author_ids) WITH ORDINALITY AS a(id, n)
    ON CONFLICT DO NOTHING;
  END IF;
  IF p_category_ids IS NOT NULL THEN
    DELETE FROM cms_content_categories WHERE content_id = c.id;
    INSERT INTO cms_content_categories (content_id, category_id)
    SELECT DISTINCT c.id, x FROM unnest(p_category_ids) x;
  END IF;
  IF p_tag_ids IS NOT NULL THEN
    DELETE FROM cms_content_tags WHERE content_id = c.id;
    INSERT INTO cms_content_tags (content_id, tag_id)
    SELECT DISTINCT c.id, x FROM unnest(p_tag_ids) x;
  END IF;
  IF p_related_ids IS NOT NULL THEN
    DELETE FROM cms_related_content WHERE content_id = c.id;
    INSERT INTO cms_related_content (content_id, related_id, position)
    SELECT c.id, x.id, (x.n - 1)::smallint FROM unnest(p_related_ids) WITH ORDINALITY AS x(id, n)
    WHERE x.id <> c.id
    ON CONFLICT DO NOTHING;
  END IF;

  IF p_revision = 'manual' OR (
    p_revision = 'autosave' AND NOT EXISTS (
      SELECT 1 FROM cms_revisions
      WHERE content_id = c.id AND kind IN ('autosave', 'manual') AND created_at > now() - interval '10 minutes'
    )
  ) THEN
    INSERT INTO cms_revisions (content_id, kind, snapshot, created_by)
    VALUES (c.id, p_revision, cms_content_snapshot(c.id), p_actor);
  END IF;

  RETURN jsonb_build_object('lock_version', v_lock, 'updated_at', v_updated_at);
END;
$$;

-- Publishing ----------------------------------------------------------------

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

  IF btrim(c.title) = '' THEN
    RAISE EXCEPTION 'cms_invalid: a title is required';
  END IF;

  SELECT coalesce(array_agg(author_id ORDER BY position, author_id), '{}') INTO v_author_ids
    FROM cms_content_authors WHERE content_id = c.id;
  IF cardinality(v_author_ids) = 0 THEN
    RAISE EXCEPTION 'cms_invalid: at least one author is required';
  END IF;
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
      UNION SELECT x FROM cms_jsonb_asset_ids(coalesce(c.challenge, '{}'::jsonb)) x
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

-- Asset clean-up ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cms_unreferenced_assets(p_older_than interval)
RETURNS TABLE (id uuid, key text)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH refs AS (
    SELECT cover_asset_id AS id FROM cms_content WHERE cover_asset_id IS NOT NULL
    UNION SELECT og_asset_id FROM cms_content WHERE og_asset_id IS NOT NULL
    UNION SELECT avatar_asset_id FROM cms_authors WHERE avatar_asset_id IS NOT NULL
    UNION SELECT x FROM cms_content, LATERAL cms_jsonb_asset_ids(body) x
    UNION SELECT x FROM cms_content, LATERAL cms_jsonb_asset_ids(challenge) x WHERE challenge IS NOT NULL
    UNION SELECT x FROM cms_guide_sections, LATERAL cms_jsonb_asset_ids(body) x
    UNION SELECT k::uuid FROM cms_content_published, LATERAL jsonb_object_keys(assets) k
    UNION SELECT x FROM cms_revisions, LATERAL cms_jsonb_asset_ids(snapshot) x
  )
  SELECT a.id, a.key
  FROM cms_assets a
  WHERE a.status = 'ready'
    AND a.created_at < now() - p_older_than
    AND NOT EXISTS (SELECT 1 FROM refs WHERE refs.id = a.id);
$$;

-- CREATE OR REPLACE keeps the grants from the original migrations; restated
-- so this file reads on its own.
REVOKE EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_unreferenced_assets(interval) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_publish(uuid, uuid, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_unreferenced_assets(interval) TO service_role;
