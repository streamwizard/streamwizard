-- CMS: keep the version a save replaces.
--
-- Until now an autosave copied the post after its own change, at most once per
-- 10 minutes, so whatever was written in between and then overwritten was in
-- no version. cms_save_draft now keeps the state it is about to replace,
-- credited to the person who wrote it and dated when they did.
--
-- The state in the draft right now is therefore not always in cms_revisions;
-- it is in cms_content. cms_publish replaces nothing in the working copy and
-- keeps its own 'publish' version, so it doesn't change here.

-- When the content itself last changed, and by whom. updated_at and
-- updated_by also move for a publish, a schedule or a review, and so can't
-- say who wrote the text.
ALTER TABLE public.cms_content
  ADD COLUMN draft_saved_at timestamptz,
  ADD COLUMN draft_saved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.cms_content.draft_saved_at IS
  'When cms_save_draft last changed the content. null = nothing saved since it was created.';
COMMENT ON COLUMN public.cms_content.draft_saved_by IS 'Who made that change.';

-- The best answer for existing posts. Without the trigger, or every live post
-- would look edited after its last publish.
ALTER TABLE public.cms_content DISABLE TRIGGER cms_content_updated_at;
UPDATE public.cms_content SET draft_saved_at = updated_at, draft_saved_by = updated_by;
ALTER TABLE public.cms_content ENABLE TRIGGER cms_content_updated_at;

-- Rewritten from its definition in 20261022120000: a version holds what was
-- written, not when the draft was saved.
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

-- Rewritten from its definition in 20261222141500. Everything up to the
-- versions at the end is unchanged.
--
-- p_revision: 'autosave' keeps the replaced state when it isn't in the history
-- yet and it would be a loss (the rules are below), 'manual' also stores the
-- new state, 'restore' always keeps the replaced state, 'none' stores nothing.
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
  v_before jsonb;
  v_changed boolean;
  v_saved_at timestamptz := clock_timestamp();
  v_last_at timestamptz;
  v_last jsonb;
BEGIN
  IF p_revision NOT IN ('autosave', 'manual', 'restore', 'none') THEN
    RAISE EXCEPTION 'cms_invalid: unknown revision kind %', p_revision;
  END IF;
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  r := jsonb_populate_record(c, coalesce(p_fields, '{}'::jsonb));
  v_before := cms_content_snapshot(c.id);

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

  -- The clock time: now() is when the transaction began, which can be before
  -- a save or publish this one had to wait for.
  v_changed := cms_content_snapshot(c.id) IS DISTINCT FROM v_before;
  IF v_changed THEN
    UPDATE cms_content SET draft_saved_at = v_saved_at, draft_saved_by = p_actor WHERE id = c.id;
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

  RETURN jsonb_build_object('lock_version', v_lock, 'updated_at', v_updated_at);
END;
$$;

-- Rewritten from its definition in 20261014120300. The state it replaces is
-- kept by cms_save_draft now, credited to its writer, and only when the
-- newest version doesn't hold it already.
CREATE OR REPLACE FUNCTION public.cms_restore_revision(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_revision_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  s jsonb;
BEGIN
  SELECT snapshot INTO s FROM cms_revisions WHERE id = p_revision_id AND content_id = p_content_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  PERFORM cms_lock_content(p_content_id, p_expected_lock_version);

  -- Assets a revision points at are never cleaned up while it exists, but a
  -- cover could still have been deleted by hand.
  IF s->>'cover_asset_id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cms_assets WHERE id = (s->>'cover_asset_id')::uuid) THEN
    s := s || '{"cover_asset_id": null}'::jsonb;
  END IF;
  IF s->>'og_asset_id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cms_assets WHERE id = (s->>'og_asset_id')::uuid) THEN
    s := s || '{"og_asset_id": null}'::jsonb;
  END IF;
  IF s->>'primary_category_id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cms_categories WHERE id = (s->>'primary_category_id')::uuid) THEN
    s := s || '{"primary_category_id": null}'::jsonb;
  END IF;

  RETURN cms_save_draft(
    p_content_id,
    p_actor,
    NULL,
    s - 'id' - 'type' - 'sections' - 'author_ids' - 'category_ids' - 'tag_ids' - 'related_ids',
    coalesce(s->'sections', '[]'::jsonb),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'author_ids', '[]')) x WHERE x::uuid IN (SELECT id FROM cms_authors)),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'category_ids', '[]')) x WHERE x::uuid IN (SELECT id FROM cms_categories)),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'tag_ids', '[]')) x WHERE x::uuid IN (SELECT id FROM cms_tags)),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'related_ids', '[]')) x WHERE x::uuid IN (SELECT id FROM cms_content WHERE deleted_at IS NULL)),
    'restore'
  );
END;
$$;

-- CREATE OR REPLACE keeps the grants from the original migrations; restated
-- so this file reads on its own.
REVOKE EXECUTE ON FUNCTION public.cms_content_snapshot(uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_restore_revision(uuid, uuid, integer, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_content_snapshot(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_save_draft(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_restore_revision(uuid, uuid, integer, uuid) TO service_role;
