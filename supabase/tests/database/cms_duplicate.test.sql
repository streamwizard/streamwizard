-- Duplicating a post. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(33);

CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (split_part(p, ' ', 1) || '690000-0000-4000-8000-00000000000' || split_part(p, ' ', 2))::uuid;
$$;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  (pg_temp.u('a1 1'), 'writer@pgtap.test', '{"provider":"email"}', '{}'),
  (pg_temp.u('a1 2'), 'copier@pgtap.test', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES (pg_temp.u('b1 1'), 'pgtap-one', 'One'), (pg_temp.u('b1 2'), 'pgtap-two', 'Two');
INSERT INTO cms_categories (id, slug, name) VALUES (pg_temp.u('c1 1'), 'pgtap-a', 'A'), (pg_temp.u('c1 2'), 'pgtap-b', 'B');
INSERT INTO cms_tags (id, slug, name) VALUES (pg_temp.u('d1 1'), 'pgtap-alerts', 'Alerts'), (pg_temp.u('d1 2'), 'pgtap-obs', 'OBS');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status)
  SELECT pg_temp.u('a2 ' || n), 'cms/pgtap/' || n || '.png', 'image/png', 100, 16, 9, 'x', 'ready' FROM generate_series(1, 2) n;
INSERT INTO cms_content (id, type, title, slug) VALUES
  (pg_temp.u('e1 2'), 'blog', 'Related', 'pgtap-related'), (pg_temp.u('e1 3'), 'blog', 'Trashed', 'pgtap-trashed');

-- A guide with everything set, live, with a review, a comment and a version.
INSERT INTO cms_content (
  id, type, title, slug, excerpt, summary, cover_asset_id, og_asset_id, body, body_text, toc, word_count,
  reading_time_minutes, seo_title, seo_description, canonical_url, noindex, primary_category_id, is_featured,
  pinned_rank, comments_enabled, difficulty, estimated_minutes, prerequisites, created_by, updated_by
) VALUES (
  pg_temp.u('e1 1'), 'guide', 'Set up OBS', 'pgtap-set-up-obs', 'Excerpt', 'Summary', pg_temp.u('a2 1'), pg_temp.u('a2 2'),
  '{"type": "doc", "attrs": {"v": 99}, "content": [{"type": "paragraph"}]}', 'Body', '[{"level": 2, "text": "One", "anchor": "one"}]', 12,
  3, 'SEO title', 'SEO description', 'https://example.com/a', true, pg_temp.u('c1 2'), true,
  4, false, 'advanced', 25, '[{"text": "OBS"}]', pg_temp.u('a1 1'), pg_temp.u('a1 1')
);
INSERT INTO cms_guide_sections (id, content_id, position, title, anchor, body, body_text) VALUES
  (pg_temp.u('f1 1'), pg_temp.u('e1 1'), 0, 'One', 'one', '{"type": "doc", "content": [{"type": "paragraph"}]}', 'First'),
  (pg_temp.u('f1 2'), pg_temp.u('e1 1'), 1, 'Two', 'two', '{"type": "doc", "content": []}', 'Second');
INSERT INTO cms_content_authors VALUES (pg_temp.u('e1 1'), pg_temp.u('b1 2'), 0), (pg_temp.u('e1 1'), pg_temp.u('b1 1'), 1);
INSERT INTO cms_content_categories SELECT pg_temp.u('e1 1'), id FROM cms_categories WHERE slug LIKE 'pgtap-%';
INSERT INTO cms_content_tags SELECT pg_temp.u('e1 1'), id FROM cms_tags WHERE slug LIKE 'pgtap-%';
INSERT INTO cms_related_content VALUES (pg_temp.u('e1 1'), pg_temp.u('e1 3'), 0), (pg_temp.u('e1 1'), pg_temp.u('e1 2'), 1);
SELECT cms_publish(pg_temp.u('e1 1'), pg_temp.u('a1 1'), NULL, false);
SELECT cms_set_review_state(pg_temp.u('e1 1'), 'approved', pg_temp.u('a1 1'));
INSERT INTO cms_comments (content_id, section_id, body, created_by) VALUES (pg_temp.u('e1 1'), pg_temp.u('f1 1'), 'Nice', pg_temp.u('a1 1'));

CREATE TEMP TABLE before AS SELECT to_jsonb(c) AS post, cms_content_snapshot(c.id) AS content,
  (SELECT to_jsonb(p) FROM cms_content_published p WHERE p.content_id = c.id) AS live
  FROM cms_content c WHERE c.id = pg_temp.u('e1 1');
CREATE TEMP TABLE copy AS SELECT cms_duplicate(pg_temp.u('e1 1'), pg_temp.u('a1 2'), 'Set up OBS (copy)', 'untitled-0a1b2c3d') AS id;
CREATE FUNCTION pg_temp.copied() RETURNS cms_content LANGUAGE sql AS $$ SELECT c FROM cms_content c JOIN copy USING (id) $$;

-- Every column of cms_content is either copied or on this list. A new column
-- fails here until someone decides, and adds it to cms_duplicate or to the list.
CREATE TEMP TABLE own_columns AS SELECT unnest(ARRAY[
  'id', 'title', 'slug', 'canonical_url', 'noindex', 'is_featured', 'pinned_rank', 'comments_enabled',
  'status', 'publish_at', 'scheduled_by', 'schedule_error', 'planned_revision_id', 'first_published_at', 'content_updated_at',
  'review_state', 'reviewed_by', 'reviewed_at', 'lock_version', 'draft_saved_at', 'draft_saved_by',
  'content_version', 'last_save_editor', 'last_save_number',
  'created_by', 'updated_by', 'created_at', 'updated_at', 'deleted_at'
]) AS name;
SELECT is(
  to_jsonb(pg_temp.copied()) - (SELECT array_agg(name) FROM own_columns),
  (SELECT post - (SELECT array_agg(name) FROM own_columns) FROM before),
  'every other column is the same in the copy');
SELECT is(
  (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a, before b
    WHERE a.attrelid = 'public.cms_content'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN (SELECT name FROM own_columns) AND b.post->a.attname IN ('null'::jsonb, '[]'::jsonb)),
  -- challenge is tested below; body_asset_ids follows from the body.
  ARRAY['body_asset_ids', 'challenge'], 'and this guide has a value in each of them');

-- Its own title, address and status -------------------------------------------
SELECT is((pg_temp.copied()).title, 'Set up OBS (copy)', 'it has the title it was given');
SELECT is((pg_temp.copied()).slug, 'untitled-0a1b2c3d', 'and its own address');
SELECT is((pg_temp.copied()).status, 'draft', 'a copy of a live post is a draft');
SELECT results_eq(
  $$SELECT canonical_url, noindex, is_featured, pinned_rank, comments_enabled FROM cms_content JOIN copy USING (id)$$,
  $$VALUES (NULL::text, false, false, NULL::smallint, true)$$, 'its settings are those of a new post');
SELECT results_eq(
  $$SELECT publish_at, scheduled_by, first_published_at, content_updated_at, reviewed_by, reviewed_at FROM cms_content JOIN copy USING (id)$$,
  $$VALUES (NULL::timestamptz, NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::uuid, NULL::timestamptz)$$,
  'no schedule, publish dates or reviewer');
SELECT is((pg_temp.copied()).review_state, 'none', 'nor a review');
SELECT results_eq(
  $$SELECT created_by, updated_by, draft_saved_by, lock_version FROM cms_content JOIN copy USING (id)$$,
  $$VALUES (pg_temp.u('a1 2'), pg_temp.u('a1 2'), pg_temp.u('a1 2'), 0)$$, 'it belongs to whoever made it');
SELECT ok((pg_temp.copied()).draft_saved_at IS NOT NULL, 'and counts as written, so its first version is kept');

SELECT is((SELECT count(*)::int FROM cms_content_published p JOIN copy ON p.content_id = copy.id), 0, 'the copy isn''t live');
SELECT is((SELECT count(*)::int FROM cms_comments x JOIN copy ON x.content_id = copy.id), 0, 'comments stay behind');
SELECT is((SELECT count(*)::int FROM cms_revisions x JOIN copy ON x.content_id = copy.id), 0, 'versions too');

-- Sections and links --------------------------------------------------------
SELECT results_eq(
  $$SELECT s.position, s.title, s.anchor, s.body, s.body_text FROM cms_guide_sections s JOIN copy ON s.content_id = copy.id ORDER BY 1$$,
  $$SELECT s.position, s.title, s.anchor, s.body, s.body_text FROM cms_guide_sections s WHERE s.content_id = pg_temp.u('e1 1') ORDER BY 1$$,
  'the sections are the same');
SELECT is_empty(
  $$SELECT s.id FROM cms_guide_sections s JOIN copy ON s.content_id = copy.id WHERE s.id IN (pg_temp.u('f1 1'), pg_temp.u('f1 2'))$$,
  'with ids of their own');
SELECT is(
  cms_content_snapshot((SELECT id FROM copy))->'author_ids', jsonb_build_array(pg_temp.u('b1 2'), pg_temp.u('b1 1')), 'authors in order');
SELECT is(
  (SELECT s->'category_ids' || (s->'tag_ids') || (s->'related_ids') FROM cms_content_snapshot((SELECT id FROM copy)) s),
  (SELECT content->'category_ids' || (content->'tag_ids') || (content->'related_ids') FROM before), 'categories, tags and related posts');

-- The original and the copy don't touch each other ------------------------------
SELECT is((SELECT to_jsonb(c) FROM cms_content c WHERE id = pg_temp.u('e1 1')), (SELECT post FROM before), 'the original''s row didn''t change');
SELECT cms_save_draft(
  (SELECT id FROM copy), pg_temp.u('a1 2'), 0, '{"title": "Other", "cover_asset_id": null}',
  jsonb_build_array(jsonb_build_object('title', 'New', 'anchor', 'new')), '{}', '{}', '{}', '{}');
SELECT is(cms_content_snapshot(pg_temp.u('e1 1')), (SELECT content FROM before), 'changing the copy leaves the original alone');
SELECT is(
  (SELECT to_jsonb(p) FROM cms_content_published p WHERE p.content_id = pg_temp.u('e1 1')), (SELECT live FROM before),
  'and what is on the site');

-- What was deleted since is left out ---------------------------------------------
UPDATE cms_authors SET deleted_at = now() WHERE id = pg_temp.u('b1 2');
UPDATE cms_content SET deleted_at = now() WHERE id = pg_temp.u('e1 3');
DELETE FROM cms_tags WHERE id = pg_temp.u('d1 1');
DELETE FROM cms_categories WHERE id = pg_temp.u('c1 2');
ALTER TABLE cms_assets DISABLE TRIGGER cms_assets_refuse_used_delete;
DELETE FROM cms_assets WHERE id = pg_temp.u('a2 1');
ALTER TABLE cms_assets ENABLE TRIGGER cms_assets_refuse_used_delete;
TRUNCATE copy;
INSERT INTO copy SELECT cms_duplicate(pg_temp.u('e1 1'), pg_temp.u('a1 2'), 'Set up OBS (copy)', 'untitled-0a1b2c3e');
SELECT is(cms_content_snapshot((SELECT id FROM copy))->'author_ids', jsonb_build_array(pg_temp.u('b1 1')), 'a deleted author isn''t credited on a new post');
SELECT is(
  (SELECT s->'category_ids' || (s->'tag_ids') || (s->'related_ids') FROM cms_content_snapshot((SELECT id FROM copy)) s),
  jsonb_build_array(pg_temp.u('c1 1'), pg_temp.u('d1 2'), pg_temp.u('e1 2')), 'nor the category, tag and related post that are gone');
SELECT is((pg_temp.copied()).cover_asset_id, NULL, 'nor the image');
SELECT is((pg_temp.copied()).og_asset_id, pg_temp.u('a2 2'), 'the image that is left stays');

-- A scheduled challenge, long past its time ----------------------------------------
INSERT INTO cms_content (id, type, title, slug, status, publish_at, scheduled_by, schedule_error, challenge) VALUES
  (pg_temp.u('e1 4'), 'challenge', 'One block', 'pgtap-one-block', 'scheduled', now() - interval '1 hour', pg_temp.u('a1 1'), 'temporary', '{"loader": "paper"}');
TRUNCATE copy;
INSERT INTO copy SELECT cms_duplicate(pg_temp.u('e1 4'), pg_temp.u('a1 2'), 'One block (copy)', 'untitled-0a1b2c3f');
SELECT results_eq(
  $$SELECT status, publish_at, scheduled_by, schedule_error FROM cms_content JOIN copy USING (id)$$,
  $$VALUES ('draft', NULL::timestamptz, NULL::uuid, NULL::text)$$, 'a copy of a scheduled post isn''t scheduled');
SELECT is((pg_temp.copied()).challenge, '{"loader": "paper"}'::jsonb, 'a challenge keeps its download, commands and settings');
SELECT is((SELECT status FROM cms_content WHERE id = pg_temp.u('e1 4')), 'scheduled', 'the original stays scheduled');

-- Trash, unknown posts and who may -------------------------------------------------
SELECT throws_ok($$SELECT cms_duplicate(pg_temp.u('e1 3'), NULL, 'x', 'untitled-00000000')$$, 'P0001', 'cms_not_found', 'a post in the trash can''t be duplicated');
SELECT throws_ok($$SELECT cms_duplicate(pg_temp.u('e1 9'), NULL, 'x', 'untitled-00000000')$$, 'P0001', 'cms_not_found', 'nor one that doesn''t exist');
SELECT ok(has_function_privilege('service_role', 'cms_duplicate(uuid, uuid, text, text)', 'EXECUTE'), 'the service role may');
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT cms_duplicate('e1690000-0000-4000-8000-000000000001', NULL, 'x', 'untitled-00000000')$$, '42501', NULL, 'anon may not');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT cms_duplicate('e1690000-0000-4000-8000-000000000001', NULL, 'x', 'untitled-00000000')$$, '42501', NULL, 'signed-in users may not');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT cms_duplicate('e1690000-0000-4000-8000-000000000001', NULL, 'x', 'untitled-00000000')$$, 'and it works as the service role');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
