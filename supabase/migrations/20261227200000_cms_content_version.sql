-- CMS: a save only conflicts with another save of the text.
--
-- Every change to a post raises lock_version, publishing and scheduling
-- included, and a save had to carry the newest one. So an open editor was told
-- that someone else saved when a colleague or the scheduler had only published,
-- and when its own save had landed but the answer never arrived.
--
-- content_version only goes up when a save changes the draft: the fields, the
-- guide's sections, authors, categories, tags and related posts.
-- last_save_editor and last_save_number say which open editor saved last, and
-- which of its saves that was. An editor numbers its saves 1, 2, 3, and a
-- second try gets a new number.
--
-- cms_save_draft takes them in three new arguments, all optional. A call with
-- the old arguments still works like before: it is checked on lock_version.
ALTER TABLE public.cms_content
  ADD COLUMN content_version integer NOT NULL DEFAULT 0,
  ADD COLUMN last_save_editor uuid,
  ADD COLUMN last_save_number integer;

-- Rewritten from its definition in 20261224160000. The only change: a version
-- of the text doesn't hold the three new columns.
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
      - 'body_asset_ids'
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

-- The old function has to go first: with defaults for the new arguments, a
-- call with the old ones would fit both.
DROP FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text);

-- Rewritten from its definition in 20261224120000. New: the check on who saved
-- last, right after the lock; the three columns; and content_version in what it
-- returns.
--
-- p_expected_content_version: the version the text was written on. Another one
-- is a conflict, unless this same editor made the last save.
CREATE FUNCTION public.cms_save_draft(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_fields jsonb,
  p_sections jsonb DEFAULT NULL,
  p_author_ids uuid[] DEFAULT NULL,
  p_category_ids uuid[] DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL,
  p_related_ids uuid[] DEFAULT NULL,
  p_revision text DEFAULT 'autosave',
  p_expected_content_version integer DEFAULT NULL,
  p_editor_id uuid DEFAULT NULL,
  p_save_number integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  r cms_content;
  v_lock integer;
  v_content_version integer;
  v_updated_at timestamptz;
  v_section jsonb;
  v_keep uuid[] := '{}';
  v_id uuid;
  v_before jsonb;
  v_changed boolean;
  v_saved_at timestamptz := clock_timestamp();
  v_last_at timestamptz;
  v_last jsonb;
  v_image_ids uuid[];
  v_found uuid[];
  v_left_out jsonb := '{}';
BEGIN
  IF p_revision NOT IN ('autosave', 'manual', 'restore', 'none') THEN
    RAISE EXCEPTION 'cms_invalid: unknown revision kind %', p_revision;
  END IF;
  IF (p_editor_id IS NULL) <> (p_save_number IS NULL) THEN
    RAISE EXCEPTION 'cms_invalid: a numbered save needs both its editor and its number';
  END IF;
  -- Before the post itself: deleting a category locks the category and then the
  -- posts it is the main one of. Taken the other way round here, the two could
  -- end up waiting for each other.
  PERFORM 1 FROM cms_categories
    WHERE id = ANY (p_category_ids) OR id = (p_fields->>'primary_category_id')::uuid
    ORDER BY id FOR KEY SHARE;

  c := cms_lock_content(p_content_id, p_expected_lock_version);
  IF p_editor_id = c.last_save_editor THEN
    -- Nobody saved after this editor did. Its next save builds on that one,
    -- also when it never heard that it landed. A save that was overtaken by a
    -- newer one of the same editor is too late.
    IF p_save_number <= c.last_save_number THEN
      RAISE EXCEPTION 'cms_conflict';
    END IF;
  ELSIF p_expected_content_version <> c.content_version THEN
    RAISE EXCEPTION 'cms_conflict';
  END IF;
  r := jsonb_populate_record(c, coalesce(p_fields, '{}'::jsonb));
  v_before := cms_content_snapshot(c.id);

  -- What was deleted while the post was open is left out, so the rest still
  -- saves. KEY SHARE makes a delete at this moment either finish first, and
  -- then the row isn't found here, or wait until this post uses the row.
  IF p_author_ids IS NOT NULL THEN
    v_found := ARRAY(SELECT id FROM cms_authors WHERE id = ANY (p_author_ids) ORDER BY id FOR KEY SHARE);
    v_left_out := v_left_out || cms_left_out('author_ids', p_author_ids, v_found);
    p_author_ids := ARRAY(SELECT x FROM unnest(p_author_ids) WITH ORDINALITY AS t(x, n) WHERE x = ANY (v_found) ORDER BY n);
  END IF;
  IF p_category_ids IS NOT NULL THEN
    v_found := ARRAY(SELECT id FROM cms_categories WHERE id = ANY (p_category_ids));
    v_left_out := v_left_out || cms_left_out('category_ids', p_category_ids, v_found);
    p_category_ids := ARRAY(SELECT x FROM unnest(p_category_ids) WITH ORDINALITY AS t(x, n) WHERE x = ANY (v_found) ORDER BY n);
  END IF;
  IF p_tag_ids IS NOT NULL THEN
    v_found := ARRAY(SELECT id FROM cms_tags WHERE id = ANY (p_tag_ids) ORDER BY id FOR KEY SHARE);
    v_left_out := v_left_out || cms_left_out('tag_ids', p_tag_ids, v_found);
    p_tag_ids := ARRAY(SELECT x FROM unnest(p_tag_ids) WITH ORDINALITY AS t(x, n) WHERE x = ANY (v_found) ORDER BY n);
  END IF;
  IF p_related_ids IS NOT NULL THEN
    -- Not locked: two posts that name each other, saved at once, would wait for each other.
    v_found := ARRAY(SELECT id FROM cms_content WHERE id = ANY (p_related_ids));
    v_left_out := v_left_out || cms_left_out('related_ids', p_related_ids, v_found);
    p_related_ids := ARRAY(SELECT x FROM unnest(p_related_ids) WITH ORDINALITY AS t(x, n) WHERE x = ANY (v_found) ORDER BY n);
  END IF;
  -- The first category that is left takes over as the main one, like in the editor.
  IF NOT EXISTS (SELECT 1 FROM cms_categories WHERE id = r.primary_category_id) THEN
    r.primary_category_id := CASE WHEN r.primary_category_id IS NOT NULL THEN p_category_ids[1] END;
  END IF;

  -- The images in the text have no foreign key, so the lock is what keeps them.
  v_image_ids := ARRAY(
    SELECT x FROM (
      SELECT r.cover_asset_id AS x
      UNION SELECT r.og_asset_id
      UNION SELECT cms_jsonb_asset_ids(r.body)
      UNION SELECT cms_jsonb_asset_ids(p_sections)
    ) used WHERE x IS NOT NULL
  );
  v_found := ARRAY(SELECT id FROM cms_assets WHERE id = ANY (v_image_ids) ORDER BY id FOR KEY SHARE);
  v_left_out := v_left_out || cms_left_out('image_ids', v_image_ids, v_found);
  IF NOT (r.cover_asset_id = ANY (v_found)) THEN
    r.cover_asset_id := NULL;
  END IF;
  IF NOT (r.og_asset_id = ANY (v_found)) THEN
    r.og_asset_id := NULL;
  END IF;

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
    -- Also for a save that changes nothing, and empty for one without a number:
    -- they say who saved last, whatever it was.
    last_save_editor = p_editor_id,
    last_save_number = p_save_number,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version, content_version, updated_at INTO v_lock, v_content_version, v_updated_at;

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

  -- The clock time: now() is when the transaction began, which can be before
  -- a save or publish this one had to wait for.
  v_changed := cms_content_snapshot(c.id) IS DISTINCT FROM v_before;
  IF v_changed THEN
    UPDATE cms_content SET
      content_version = content_version + 1, draft_saved_at = v_saved_at, draft_saved_by = p_actor
    WHERE id = c.id
    RETURNING content_version INTO v_content_version;
  END IF;

  IF p_revision <> 'none' THEN
    SELECT created_at, snapshot INTO v_last_at, v_last
      FROM cms_revisions WHERE content_id = c.id ORDER BY created_at DESC LIMIT 1;

    -- Keep what this save replaced, unless the newest version already holds it.
    -- A post nobody has saved yet has nothing worth keeping.
    IF v_changed AND v_last IS DISTINCT FROM v_before
      AND (c.draft_saved_at IS NOT NULL OR p_revision = 'restore')
      AND (
        p_revision = 'restore'
        -- Someone else takes over.
        OR p_actor IS DISTINCT FROM c.draft_saved_by
        -- A new writing session.
        OR c.draft_saved_at < now() - interval '5 minutes'
        -- A long session: one version per 10 minutes.
        OR coalesce(v_last_at, c.created_at) < now() - interval '10 minutes'
        -- Most of the text is about to go.
        OR (c.word_count >= 50 AND r.word_count < c.word_count / 2.0)
      )
    THEN
      -- Dated when it was written, but always after the version before it, so
      -- the list stays in order.
      v_last_at := greatest(coalesce(c.draft_saved_at, c.updated_at), v_last_at + interval '1 microsecond');
      INSERT INTO cms_revisions (content_id, kind, snapshot, created_by, created_at)
      VALUES (
        c.id, CASE WHEN p_revision = 'restore' THEN 'restore' ELSE 'autosave' END,
        v_before, c.draft_saved_by, v_last_at
      );
    END IF;

    -- The new state itself: when asked for, and once to start the history.
    IF p_revision = 'manual' OR (p_revision = 'autosave' AND v_last_at IS NULL) THEN
      INSERT INTO cms_revisions (content_id, kind, snapshot, created_by, created_at)
      VALUES (
        c.id, p_revision, cms_content_snapshot(c.id), p_actor,
        greatest(v_saved_at, v_last_at + interval '1 microsecond')
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'lock_version', v_lock, 'content_version', v_content_version, 'updated_at', v_updated_at, 'left_out', v_left_out
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text, integer, uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text, integer, uuid, integer) TO service_role;
