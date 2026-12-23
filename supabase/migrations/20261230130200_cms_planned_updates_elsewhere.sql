-- CMS: what else has to know about a planned update (SW-716).

-- Rewritten from its definition in 20261225125000. New: a planned update is
-- cancelled, and a failed one isn't reported any more: there is no live post to
-- update.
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
    publish_at = NULL,
    scheduled_by = NULL,
    schedule_error = NULL,
    planned_revision_id = NULL,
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

-- Rewritten from its definition in 20261225125000, with the same for the
-- planned update.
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
    planned_revision_id = NULL,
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

-- Rewritten from its definition in 20261227190100. New: the images of the
-- version that is planned. They count as used, so they can't be deleted before
-- it goes live, and the library says why.
CREATE OR REPLACE FUNCTION public.cms_asset_places()
RETURNS TABLE (asset_id uuid, place text, content_id uuid, author_id uuid, section_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT cover_asset_id, 'cover', id, NULL::uuid, NULL::uuid FROM public.cms_content WHERE cover_asset_id IS NOT NULL
  UNION ALL SELECT og_asset_id, 'share_image', id, NULL, NULL FROM public.cms_content WHERE og_asset_id IS NOT NULL
  UNION ALL SELECT x, 'text', id, NULL, NULL FROM public.cms_content, LATERAL unnest(body_asset_ids) x
  UNION ALL SELECT x, 'section', content_id, NULL, id FROM public.cms_guide_sections, LATERAL unnest(body_asset_ids) x
  UNION ALL SELECT k::uuid, 'live', content_id, NULL, NULL FROM public.cms_content_published, LATERAL jsonb_object_keys(assets) k
  UNION ALL SELECT x, CASE WHEN c.id IS NULL THEN 'version' ELSE 'planned' END, r.content_id, NULL, NULL
    FROM public.cms_revisions r LEFT JOIN public.cms_content c ON c.planned_revision_id = r.id, LATERAL unnest(r.asset_ids) x
  UNION ALL SELECT avatar_asset_id, 'avatar', NULL, id, NULL FROM public.cms_authors WHERE avatar_asset_id IS NOT NULL;
$$;

-- Rewritten from its definition in 20261226105000. The only change: an address
-- that a planned update moves to counts as taken, like a scheduled post's.
CREATE OR REPLACE FUNCTION public.cms_restore_revision(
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
      SELECT k.title FROM public.cms_slug_claims(v_type, s->>'slug') k WHERE k.content_id <> p_content_id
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

-- Rewritten from its definition in 20261227210000. New: a planned version gets
-- the tag that stays. Its post is locked with the others, because going live
-- reads the version.
CREATE OR REPLACE FUNCTION public.cms_merge_tags(p_source_id uuid, p_target_id uuid, p_cache_tags text[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_found integer;
  v_posts jsonb;
  v_names bigint;
BEGIN
  IF p_source_id = p_target_id THEN
    RAISE EXCEPTION 'cms_invalid: a tag can''t be merged into itself';
  END IF;

  -- The row lock saving and publishing take. Without it, a publish that already
  -- read the post's tags could write the old id back after this. Posts before
  -- tags, the order a save takes them in.
  PERFORM 1 FROM cms_content c
  WHERE c.id IN (
    SELECT t.content_id FROM cms_content_tags t WHERE t.tag_id = p_source_id
    UNION SELECT p.content_id FROM cms_content_published p WHERE p.tag_ids @> ARRAY[p_source_id]
    UNION SELECT u.id FROM cms_content u JOIN cms_revisions r ON r.id = u.planned_revision_id WHERE r.snapshot->'tag_ids' ? p_source_id::text
  )
  ORDER BY c.id
  FOR UPDATE;

  PERFORM 1 FROM cms_tags WHERE id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  IF v_found <> 2 THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  INSERT INTO cms_content_tags (content_id, tag_id)
  SELECT content_id, p_target_id FROM cms_content_tags WHERE tag_id = p_source_id
  ON CONFLICT DO NOTHING;

  -- What goes live later has the tag too. Other versions keep what they had.
  UPDATE cms_revisions r SET snapshot = jsonb_set(r.snapshot, '{tag_ids}', to_jsonb(ARRAY(
    SELECT DISTINCT CASE WHEN x = p_source_id THEN p_target_id ELSE x END AS id FROM unnest(cms_jsonb_uuids(r.snapshot->'tag_ids')) x ORDER BY id
  )))
  FROM cms_content c
  WHERE c.planned_revision_id = r.id AND r.snapshot->'tag_ids' ? p_source_id::text;

  -- First, so the retry job gets to the names before the posts.
  v_names := cms_queue_cache_tags(p_cache_tags, 'immediate');

  WITH affected AS (
    SELECT p.content_id, cms_published_footprint(p) AS before
    FROM cms_content_published p
    WHERE p.tag_ids @> ARRAY[p_source_id]
  ), changed AS (
    UPDATE cms_content_published p
    -- Sorted by id like cms_publish writes them; DISTINCT for a post that had both.
    SET tag_ids = ARRAY(
      SELECT DISTINCT CASE WHEN x = p_source_id THEN p_target_id ELSE x END AS id FROM unnest(p.tag_ids) x ORDER BY id
    )
    FROM affected a
    WHERE p.content_id = a.content_id
    RETURNING p.content_id, a.before, cms_published_footprint(p) AS after
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('before', before, 'after', after, 'refresh_id', cms_queue_refresh(before, after))
      ORDER BY content_id
    ),
    '[]'::jsonb
  )
  INTO v_posts
  FROM changed;

  -- Takes the old tag's links with it.
  DELETE FROM cms_tags WHERE id = p_source_id;

  IF v_names IS NOT NULL THEN
    v_posts := jsonb_build_array(jsonb_build_object('before', NULL, 'after', NULL, 'refresh_id', v_names)) || v_posts;
  END IF;
  RETURN v_posts;
END;
$$;

-- Rewritten from its definition in 20261225132000. The only change: 'scheduled'
-- finds the live posts with a planned update too.
CREATE OR REPLACE FUNCTION public.cms_search_content(
  p_query text,
  p_type text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_review_state text DEFAULT NULL,
  p_author_id uuid DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_trash boolean DEFAULT false,
  p_sort text DEFAULT 'relevance',
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (id uuid, section_title text, snippet text, score integer, total bigint)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH input AS (
    SELECT i.q,
      lower(extensions.unaccent(i.q)) AS norm,
      -- The last part of a pasted link, or the whole query when it isn't one.
      substring(regexp_replace(i.q, '[?#].*$', '') FROM '([^/]+)/*$') AS slug
    FROM (SELECT lower(btrim(left(coalesce(p_query, ''), 300))) AS q) i
  ),
  -- Compared with strpos, not LIKE, so nothing anyone types is a wildcard.
  words AS MATERIALIZED (
    SELECT DISTINCT w.word FROM input, regexp_split_to_table(input.norm, '\s+') AS w(word) WHERE w.word <> ''
  ),
  docs AS MATERIALIZED (
    SELECT c.id, c.title, c.updated_at, c.first_published_at,
      c.id::text AS id_text,
      lower(c.slug) AS slug,
      lower(p.slug) AS live_slug,
      lower(extensions.unaccent(c.title)) AS title_text,
      lower(extensions.unaccent(concat_ws(' ', c.excerpt, c.summary,
        (SELECT string_agg(t.name, ' ') FROM public.cms_content_tags ct JOIN public.cms_tags t ON t.id = ct.tag_id WHERE ct.content_id = c.id),
        (SELECT string_agg(k.name, ' ') FROM public.cms_content_categories cc JOIN public.cms_categories k ON k.id = cc.category_id WHERE cc.content_id = c.id),
        (SELECT string_agg(a.name, ' ') FROM public.cms_content_authors ca JOIN public.cms_authors a ON a.id = ca.author_id WHERE ca.content_id = c.id)
      ))) AS meta_text,
      CASE WHEN input.q = '' THEN '' ELSE lower(extensions.unaccent(concat_ws(E'\n', c.body_text,
        (SELECT string_agg(s.title || E'\n' || s.body_text, E'\n' ORDER BY s.position) FROM public.cms_guide_sections s WHERE s.content_id = c.id)
      ))) END AS body_text
    FROM public.cms_content c
    CROSS JOIN input
    LEFT JOIN public.cms_content_published p ON p.content_id = c.id
    WHERE (c.deleted_at IS NOT NULL) = coalesce(p_trash, false)
      AND (p_type IS NULL OR c.type = p_type)
      AND CASE coalesce(p_status, '')
        WHEN '' THEN true
        WHEN 'schedule_failed' THEN c.schedule_error IS NOT NULL
        WHEN 'changed' THEN c.draft_saved_at > p.snapshot_at
        WHEN 'scheduled' THEN c.status = 'scheduled' OR c.planned_revision_id IS NOT NULL
        ELSE c.status = p_status END
      AND (p_review_state IS NULL OR c.review_state = p_review_state)
      AND (p_author_id IS NULL OR EXISTS (SELECT 1 FROM public.cms_content_authors ca WHERE ca.content_id = c.id AND ca.author_id = p_author_id))
      AND (p_category_id IS NULL OR EXISTS (SELECT 1 FROM public.cms_content_categories cc WHERE cc.content_id = c.id AND cc.category_id = p_category_id))
  ),
  scored AS (
    SELECT d.id, d.title, d.updated_at, d.first_published_at, m.all_words, a.direct,
      (m.points
        + CASE WHEN a.direct THEN 1000 ELSE 0 END
        + CASE WHEN input.q = '' THEN 0 WHEN d.title_text = input.norm THEN 50 WHEN starts_with(d.title_text, input.norm) THEN 20 ELSE 0 END
      )::integer AS score
    FROM docs d
    CROSS JOIN input
    CROSS JOIN LATERAL (
      SELECT coalesce(bool_and(x.points > 0), true) AS all_words, coalesce(sum(x.points), 0) AS points
      FROM (
        SELECT CASE
          WHEN strpos(' ' || d.title_text, ' ' || w.word) > 0 THEN 10
          WHEN strpos(d.title_text, w.word) > 0 THEN 8
          WHEN strpos(d.slug, w.word) > 0 THEN 5
          WHEN strpos(d.meta_text, w.word) > 0 THEN 4
          WHEN strpos(d.body_text, w.word) > 0 THEN 1
          ELSE 0 END AS points
        FROM words w
      ) x
    ) m
    CROSS JOIN LATERAL (
      SELECT coalesce(d.slug = input.slug, false) OR coalesce(d.live_slug = input.slug, false)
        OR strpos(input.q, d.id_text) > 0
        OR EXISTS (SELECT 1 FROM public.cms_slug_redirects r WHERE r.content_id = d.id AND r.old_slug = input.slug) AS direct
    ) a
  ),
  found AS (
    SELECT s.*, count(*) OVER () AS total,
      -- id last: rows that are otherwise equal keep one order on every page.
      row_number() OVER (ORDER BY
        CASE WHEN p_sort = 'relevance' THEN s.score END DESC,
        CASE WHEN p_sort = 'published' THEN s.first_published_at END DESC NULLS LAST,
        CASE WHEN p_sort = 'title' THEN s.title END,
        s.updated_at DESC, s.id) AS place
    FROM scored s
    WHERE s.all_words OR s.direct
    ORDER BY place
    LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
  )
  SELECT f.id, hit.section_title, hit.snippet, f.score, f.total
  FROM found f
  LEFT JOIN LATERAL (
    SELECT nullif(l.section_title, '') AS section_title,
      -- pos is counted without accents, where a character like "ß" is two. Within
      -- one line that moves it a few places at most, less than the room around it.
      CASE WHEN l.text = '' THEN NULL ELSE
        CASE WHEN l.pos > 61 THEN '…' || regexp_replace(substr(l.text, l.pos - 60, 180), '^\S{0,20}\s+', '')
          ELSE left(l.text, 180) END
        || CASE WHEN length(l.text) > greatest(l.pos - 60, 1) + 179 THEN '…' ELSE '' END
      END AS snippet
    FROM (
      SELECT line.section_title, line.part, line.nr, line.text, count(*) AS hits, min(strpos(line.norm, w.word)) AS pos
      FROM (
        SELECT src.section_title, src.part, src.nr, src.text, lower(extensions.unaccent(coalesce(src.title_line, src.text))) AS norm
        FROM (
          SELECT NULL::text AS section_title, -1 AS part, t.nr, t.text, NULL::text AS title_line
          FROM public.cms_content c, string_to_table(c.body_text, E'\n') WITH ORDINALITY AS t(text, nr) WHERE c.id = f.id
          UNION ALL
          SELECT g.title, g.position, t.nr, t.text, NULL
          FROM public.cms_guide_sections g, string_to_table(g.body_text, E'\n') WITH ORDINALITY AS t(text, nr) WHERE g.content_id = f.id
          UNION ALL
          SELECT g.title, g.position, 0, '', g.title FROM public.cms_guide_sections g WHERE g.content_id = f.id
        ) src
      ) line
      JOIN words w ON strpos(line.norm, w.word) > 0
      GROUP BY line.section_title, line.part, line.nr, line.text
    ) l
    ORDER BY l.hits DESC, l.text = '', l.part, l.nr
    LIMIT 1
  ) hit ON true
  ORDER BY f.place;
$$;
