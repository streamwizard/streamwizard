-- Empty drafts that go to the trash by themselves. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(61);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a7100000-0000-4000-8000-000000000001', 'cms-empty@example.com', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, user_id, slug, name) VALUES
  ('b7100000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000001', 'empty-maker', 'Maker'),
  ('b7100000-0000-4000-8000-000000000002', NULL, 'empty-guest', 'Guest');
INSERT INTO cms_categories (id, slug, name) VALUES ('c7100000-0000-4000-8000-000000000001', 'empty-category', 'Category');
INSERT INTO cms_tags (id, slug, name) VALUES ('d7100000-0000-4000-8000-000000000001', 'empty-tag', 'Tag');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, status) VALUES
  ('a7100000-0000-4000-8000-000000000009', 'cms/empty/image.png', 'image/png', 1, 'ready');
INSERT INTO cms_content (id, type, title, slug, body_text) VALUES
  ('e7100000-0000-4000-8000-000000000009', 'blog', 'Another post', 'empty-another', 'words');

-- Ages are set by hand here.
ALTER TABLE cms_content DISABLE TRIGGER cms_content_updated_at;

-- A new draft, made the way "New blog post" does it.
CREATE FUNCTION pg_temp.new_draft(p_type text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO cms_content (type, slug, created_by, updated_by, challenge) VALUES (
    p_type, 'untitled-' || left(md5(random()::text), 8),
    'a7100000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000001',
    CASE WHEN p_type = 'challenge' THEN
      '{"release_slug":"","loader":"paper","minecraft_version":"","links":{},"commands":[],"settings":[]}'::jsonb END
  ) RETURNING id INTO v_id;
  PERFORM cms_save_draft(v_id, 'a7100000-0000-4000-8000-000000000001', 0, '{}',
    p_author_ids => ARRAY['b7100000-0000-4000-8000-000000000001']::uuid[], p_revision => 'none');
  RETURN v_id;
END;
$$;

-- What the editor sends for a post without anything in it.
CREATE FUNCTION pg_temp.blank(p_id uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('title', '', 'slug', slug, 'body_text', '', 'toc', '[]'::jsonb, 'word_count', 0,
    'body', '{"type":"doc","attrs":{"v":3},"content":[{"type":"paragraph"}]}'::jsonb)
  FROM cms_content WHERE id = p_id
$$;

-- Whether a draft is in the trash after p_change (%1$L is its id) and p_age of nothing.
CREATE FUNCTION pg_temp.trashed(p_change text, p_type text DEFAULT 'blog', p_age interval DEFAULT '25 hours')
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE v_id uuid := pg_temp.new_draft(p_type);
BEGIN
  EXECUTE format(p_change, v_id);
  UPDATE cms_content SET created_at = now() - p_age, updated_at = now() - p_age, draft_saved_at = now() - p_age WHERE id = v_id;
  PERFORM cms_trash_empty_drafts('24 hours', 100);
  RETURN (SELECT deleted_at IS NOT NULL FROM cms_content WHERE id = v_id);
END;
$$;
CREATE FUNCTION pg_temp.trashed_with(p_fields text, p_type text DEFAULT 'blog') RETURNS boolean LANGUAGE sql AS $$
  SELECT pg_temp.trashed(format('UPDATE cms_content SET %s WHERE id = %%1$L', p_fields), p_type)
$$;

-- Empty ------------------------------------------------------------------------
SELECT ok(pg_temp.trashed('SELECT 1', t), 'an untouched new ' || t || ' goes') FROM unnest(ARRAY['blog', 'guide', 'challenge']) t;
SELECT ok(pg_temp.trashed($$SELECT cms_save_draft(%1$L, NULL, NULL, pg_temp.blank(%1$L), p_revision => 'autosave')$$),
  'one that was typed in and emptied again goes');
SELECT ok(pg_temp.trashed($$SELECT cms_save_draft(%1$L, NULL, NULL, pg_temp.blank(%1$L), p_revision => 'manual')$$),
  'also with a saved version, when that is empty too');
SELECT ok(pg_temp.trashed($$INSERT INTO cms_preview_tokens (content_id, token_hash, created_at, expires_at)
  VALUES (%1$L, sha256('empty-ended'), now() - interval '2 days', now() - interval '1 day')$$), 'a preview link that ended doesn''t keep it');

-- Somebody wrote something --------------------------------------------------------
SELECT ok(NOT pg_temp.trashed_with($$title = 'A'$$), 'a title keeps it');
SELECT ok(NOT pg_temp.trashed_with($$slug = 'my-own'$$), 'an address someone typed keeps it');
SELECT ok(NOT pg_temp.trashed_with($$slug = ''$$), 'and one someone removed');
SELECT ok(NOT pg_temp.trashed_with($$excerpt = 'A'$$), 'an excerpt keeps it');
SELECT ok(NOT pg_temp.trashed_with($$summary = 'A'$$), 'a summary keeps it');
SELECT ok(NOT pg_temp.trashed_with($$seo_title = 'A'$$), 'a search title keeps it');
SELECT ok(NOT pg_temp.trashed_with($$seo_description = 'A'$$), 'a search description keeps it');
SELECT ok(NOT pg_temp.trashed_with($$canonical_url = 'https://example.com'$$), 'a canonical address keeps it');
SELECT ok(NOT pg_temp.trashed_with(format('body = %L', '{"type":"doc","content":[' || node || ']}')), what || ' keeps it')
FROM (VALUES
  ('text', '{"type":"paragraph","content":[{"type":"text","text":"A"}]}'),
  ('a space', '{"type":"paragraph","content":[{"type":"text","text":" "}]}'),
  ('text after an empty paragraph', '{"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"A"}]}'),
  ('an empty heading', '{"type":"heading","attrs":{"level":2}}'),
  ('an image', '{"type":"image","attrs":{"assetId":"a7100000-0000-4000-8000-000000000009"}}'),
  ('a video', '{"type":"embed","attrs":{"url":"https://example.com"}}'),
  ('a block nobody knows yet', '{"type":"poll"}'),
  ('a block without a type', '{"attrs":{}}')
) AS blocks(what, node);
SELECT ok(NOT pg_temp.trashed_with($$body_text = 'A'$$), 'stored plain text keeps it');
SELECT ok(NOT pg_temp.trashed_with($$word_count = 1$$), 'a word count keeps it');
SELECT ok(cms_snapshot_has_content('{"slug": null}') AND cms_snapshot_has_content('{"a_later_field": "A"}'), 'what a snapshot can''t be judged by counts as content');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_guide_sections (content_id, position, title, anchor) VALUES (%1$L, 0, '', 'section')$$, 'guide'),
  'a section keeps it, also an empty one');
SELECT ok(NOT pg_temp.trashed_with($$challenge = challenge || '{"release_slug":"a"}'$$, 'challenge'), 'a challenge''s download keeps it');
SELECT ok(NOT pg_temp.trashed_with($$challenge = challenge || '{"loader":"fabric"}'$$, 'challenge'), 'and its mod loader');
SELECT ok(NOT pg_temp.trashed_with($$prerequisites = '[{"text":"A"}]'$$, 'guide'), 'a prerequisite keeps it');

-- Somebody picked something ----------------------------------------------------------
SELECT ok(NOT pg_temp.trashed_with($$cover_asset_id = 'a7100000-0000-4000-8000-000000000009'$$), 'a cover keeps it');
SELECT ok(NOT pg_temp.trashed_with($$og_asset_id = 'a7100000-0000-4000-8000-000000000009'$$), 'a social image keeps it');
SELECT ok(NOT pg_temp.trashed_with($$difficulty = 'beginner'$$, 'guide'), 'a difficulty keeps it');
SELECT ok(NOT pg_temp.trashed_with($$estimated_minutes = 5$$, 'guide'), 'a duration keeps it');
SELECT ok(NOT pg_temp.trashed_with($$noindex = true$$), 'noindex keeps it');
SELECT ok(NOT pg_temp.trashed_with($$is_featured = true$$), 'featured keeps it');
SELECT ok(NOT pg_temp.trashed_with($$pinned_rank = 0$$), 'a pinned place keeps it');
SELECT ok(NOT pg_temp.trashed_with($$comments_enabled = false$$), 'turning comments off keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_content_categories (content_id, category_id) VALUES (%1$L, 'c7100000-0000-4000-8000-000000000001')$$), 'a category keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_content_tags (content_id, tag_id) VALUES (%1$L, 'd7100000-0000-4000-8000-000000000001')$$), 'a tag keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_content_authors (content_id, author_id, position) VALUES (%1$L, 'b7100000-0000-4000-8000-000000000002', 1)$$), 'another author keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_related_content (content_id, related_id, position) VALUES (%1$L, 'e7100000-0000-4000-8000-000000000009', 0)$$), 'a related post keeps it');

-- Something happened around it --------------------------------------------------------
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_comments (content_id, body) VALUES (%1$L, 'Write this one?')$$), 'a comment keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_comments (content_id, body, resolved_at) VALUES (%1$L, 'Write this one?', now())$$), 'a resolved one too');
SELECT ok(NOT pg_temp.trashed($$SELECT cms_save_draft(%1$L, NULL, NULL, pg_temp.blank(%1$L) || '{"title":"Kept"}', p_revision => 'manual'),
  cms_save_draft(%1$L, NULL, NULL, pg_temp.blank(%1$L), p_revision => 'autosave')$$), 'a kept version with content keeps it, also when the draft was emptied');
SELECT ok(NOT pg_temp.trashed($$SELECT cms_set_review_state(%1$L, 'requested', NULL)$$), 'asking for a review keeps it');
SELECT ok(NOT pg_temp.trashed_with($$reviewed_at = now()$$), 'a review that was done keeps it');
SELECT ok(NOT pg_temp.trashed_with($$status = 'scheduled', publish_at = now() + interval '1 day'$$), 'a schedule keeps it');
SELECT ok(NOT pg_temp.trashed_with($$publish_at = now()$$), 'and a time on a draft');
SELECT ok(NOT pg_temp.trashed_with($$schedule_error = 'no_title'$$), 'a failed schedule keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_schedule_failures (content_id, publish_at, code) VALUES (%1$L, now(), 'no_title')$$), 'also after someone dismissed it');
SELECT ok(NOT pg_temp.trashed_with($$first_published_at = now()$$), 'having been on the site keeps it');
SELECT ok(NOT pg_temp.trashed_with($$status = 'archived'$$), 'the archive keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_related_content (content_id, related_id, position) VALUES ('e7100000-0000-4000-8000-000000000009', %1$L, 0)$$), 'being another post''s related post keeps it');
SELECT ok(NOT pg_temp.trashed($$INSERT INTO cms_preview_tokens (content_id, token_hash, expires_at) VALUES (%1$L, sha256('empty-open'), now() + interval '1 hour')$$), 'a preview link that works keeps it');

-- When, and what happens to it -----------------------------------------------------------
-- This check runs once more on every draft after it is locked.
CREATE TEMP TABLE fresh AS SELECT pg_temp.new_draft('blog') AS id;
SELECT ok(NOT cms_is_empty_draft(id, now() - interval '1 day') AND cms_is_empty_draft(id, clock_timestamp()), 'the check looks at the age') FROM fresh;
UPDATE cms_content SET status = 'archived' WHERE id = (SELECT id FROM fresh);
SELECT ok(NOT cms_is_empty_draft(id, clock_timestamp()), 'and at the status') FROM fresh;
SELECT ok(NOT pg_temp.trashed('SELECT 1', p_age => '23 hours'), 'one from less than a day ago stays');
CREATE TEMP TABLE again AS SELECT pg_temp.new_draft('blog') AS id;
UPDATE cms_content SET created_at = now() - interval '9 days', updated_at = now() - interval '9 days', draft_saved_at = now() - interval '9 days'
  WHERE id = (SELECT id FROM again);
CREATE TEMP TABLE before_trash AS SELECT c.* FROM cms_content c JOIN again USING (id);
SELECT results_eq('SELECT cms_trash_empty_drafts(''24 hours'', 100)', 'SELECT id FROM again', 'it returns what it moved');
ALTER TABLE cms_content ENABLE TRIGGER cms_content_updated_at;
UPDATE cms_content SET deleted_at = NULL WHERE id = (SELECT id FROM again);
SELECT is(
  (SELECT to_jsonb(c) - 'lock_version' - 'updated_at' FROM cms_content c JOIN again USING (id)),
  (SELECT to_jsonb(b) - 'lock_version' - 'updated_at' FROM before_trash b), 'out of the trash it is as it was');
SELECT is_empty('SELECT cms_trash_empty_drafts(''24 hours'', 100)', 'and stays for another day');
SELECT is(
  (SELECT array_agg(f) FROM unnest(ARRAY['cms_snapshot_has_content(jsonb)', 'cms_is_empty_draft(uuid, timestamptz)', 'cms_trash_empty_drafts(interval, integer)']) f
    WHERE has_function_privilege('authenticated', f, 'execute') OR has_function_privilege('anon', f, 'execute')),
  NULL, 'only the services can call these');

SELECT * FROM finish();
ROLLBACK;
