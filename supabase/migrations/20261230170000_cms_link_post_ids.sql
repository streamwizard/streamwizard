-- CMS: a link to one of our own posts also stores the id of that post
-- ("postId", next to "href" in the link mark).
--
-- Links from before this get their id the next time the post is saved. That
-- isn't an edit: it gives no "Unpublished changes", no conflict with somebody
-- else's version and no line in the history. So wherever two versions of a
-- post are compared, an id that only one of them has doesn't count.

-- Whether two snapshots (cms_content_snapshot) are the same version. A link
-- that went from one post to another, at the same address, is a change.
-- The twin of withoutNewPostIds in @repo/cms.
CREATE FUNCTION public.cms_same_version(p_a jsonb, p_b jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_a text;
  v_b text;
  -- How jsonb prints a link: the shorter key first. Quotes in somebody's own
  -- text are escaped there, so a text can't look like one.
  v_id CONSTANT text := ', "postId": "[0-9a-f-]{36}"';
  v_link CONSTANT text := '"href": "(?:[^"\\]|\\.)*"(?:, "postId": "([0-9a-f-]{36})")?';
BEGIN
  IF p_a IS NULL OR p_b IS NULL OR p_a = p_b THEN
    RETURN p_a IS NOT DISTINCT FROM p_b;
  END IF;
  v_a := p_a::text;
  v_b := p_b::text;
  IF strpos(v_a, '"postId": ') = 0 AND strpos(v_b, '"postId": ') = 0 THEN
    RETURN false;
  END IF;
  IF regexp_replace(v_a, v_id, '', 'g') <> regexp_replace(v_b, v_id, '', 'g') THEN
    RETURN false;
  END IF;
  -- The same text, so the same links in the same order.
  RETURN NOT EXISTS (
    SELECT 1 FROM regexp_matches(v_a, v_link, 'g') WITH ORDINALITY AS a(link, n)
    JOIN regexp_matches(v_b, v_link, 'g') WITH ORDINALITY AS b(link, n) USING (n)
    WHERE a.link[1] <> b.link[1]
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cms_same_version(jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_same_version(jsonb, jsonb) TO service_role;

-- Rewritten from its definition in 20261227200000. New: cms_same_version
-- decides whether the save changed anything, and whether the history holds what
-- it replaced. The ids themselves are stored either way.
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
  v_changed := NOT cms_same_version(cms_content_snapshot(c.id), v_before);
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
    IF v_changed AND NOT cms_same_version(v_last, v_before)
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

-- Rewritten from its definition in 20261228170000. New: a side is kept already
-- when only post ids differ.
CREATE OR REPLACE FUNCTION public.cms_keep_both(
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
    WHERE r.content_id = c.id AND (r.kind = 'conflict' OR r.created_at = v_last_at)
      AND public.cms_same_version(r.snapshot, v_draft)
  ) THEN
    v_last_at := greatest(c.draft_saved_at, v_last_at + interval '1 microsecond');
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'conflict', v_draft, c.draft_saved_by, v_last_at);
  END IF;

  IF NOT public.cms_same_version(v_sent, v_draft) AND NOT EXISTS (
    SELECT 1 FROM public.cms_revisions r
    WHERE r.content_id = c.id AND r.kind = 'conflict' AND public.cms_same_version(r.snapshot, v_sent)
  ) THEN
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'conflict', v_sent, p_actor, greatest(clock_timestamp(), v_last_at + interval '1 microsecond'));
  END IF;
END;
$$;

-- Rewritten from its definition in 20261230130100. New: the planned version is
-- used again when only post ids differ, and gets the ones the draft has now.
CREATE OR REPLACE FUNCTION public.cms_store_planned_version(c public.cms_content, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_version jsonb := public.cms_content_snapshot(c.id);
  v_at timestamptz;
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.cms_content_published p WHERE p.content_id = c.id AND c.draft_saved_at > p.snapshot_at
  ) THEN
    RAISE EXCEPTION 'cms_invalid: there are no changes to schedule';
  END IF;
  SELECT greatest(clock_timestamp(), max(r.created_at) + interval '1 microsecond') INTO v_at
    FROM public.cms_revisions r WHERE r.content_id = c.id;

  UPDATE public.cms_revisions SET created_at = v_at, created_by = p_actor, snapshot = v_version
    WHERE id = c.planned_revision_id AND public.cms_same_version(snapshot, v_version)
    RETURNING id INTO v_id;
  IF NOT FOUND THEN
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'planned', v_version, p_actor, v_at)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$$;
