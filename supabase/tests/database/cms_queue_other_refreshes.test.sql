-- Categories, tags, authors and alt texts queue a cache refresh with the change.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(47);

INSERT INTO cms_categories (id, slug, name, description, position) VALUES
  ('c6980000-0000-4000-8000-000000000001', 'q698-topic', 'Topic', NULL, 1);
INSERT INTO cms_tags (id, slug, name) VALUES
  ('d6980000-0000-4000-8000-000000000001', 'q698-tag', 'Tag'),
  ('d6980000-0000-4000-8000-000000000002', 'q698-old', 'Old');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, status, alt) VALUES
  ('a6980000-0000-4000-8000-000000000001', 'cms/q698/a.png', 'image/png', 1, 'ready', 'Before');
INSERT INTO cms_authors (id, slug, name) VALUES ('b6980000-0000-4000-8000-000000000001', 'q698-author', 'Author');
INSERT INTO cms_content (id, type, title, slug, body_text) VALUES
  ('e6980000-0000-4000-8000-000000000001', 'blog', 'One', 'q698-one', 'one'),
  ('e6980000-0000-4000-8000-000000000002', 'guide', 'Two', 'q698-two', 'two'),
  ('e6980000-0000-4000-8000-000000000003', 'blog', 'Draft', 'q698-draft', 'three');
INSERT INTO cms_content_authors (content_id, author_id)
SELECT id, 'b6980000-0000-4000-8000-000000000001' FROM cms_content WHERE slug LIKE 'q698-%';
INSERT INTO cms_content_tags (content_id, tag_id)
SELECT id, 'd6980000-0000-4000-8000-000000000002' FROM cms_content WHERE slug LIKE 'q698-%';
SELECT cms_publish(id, NULL, NULL, false) FROM cms_content WHERE slug IN ('q698-one', 'q698-two');
DELETE FROM cms_revalidate_queue;

-- The whole queue, a line per row, and an empty queue after it.
CREATE FUNCTION pg_temp.take_queue() RETURNS text LANGUAGE sql AS $$
  WITH gone AS (DELETE FROM cms_revalidate_queue RETURNING *)
  SELECT string_agg(format('%s %s in %s', mode, array_to_string(tags, ','), next_attempt_at - now()), '; ') FROM gone;
$$;
CREATE TEMP TABLE r (step text PRIMARY KEY, v jsonb);
GRANT ALL ON r TO service_role;
-- The id a step returned is that of the only row in the queue.
CREATE FUNCTION pg_temp.is_queued(p_step text) RETURNS boolean LANGUAGE sql AS $$
  SELECT array_agg(q.id) = ARRAY[(SELECT coalesce(v->>'refresh_id', v #>> '{}')::bigint FROM r WHERE step = p_step)]
  FROM cms_revalidate_queue q
$$;

-- Everything below is called as the role web-admin uses.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- Categories ---------------------------------------------------------------------
INSERT INTO r SELECT 'category', cms_save_category('q698-topic', 'Renamed', 1, ARRAY['cms:taxonomy', 'cms:category:x'], 'c6980000-0000-4000-8000-000000000001');
SELECT is((SELECT name FROM cms_categories WHERE slug = 'q698-topic'), 'Renamed', 'a category is renamed');
SELECT ok(pg_temp.is_queued('category'), 'and the caller gets the id of its refresh');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy,cms:category:x in 00:00:30', 'which has the cache tags, due in 30 seconds');
INSERT INTO r SELECT 'category again', cms_save_category('q698-topic', 'Renamed', 1, ARRAY['cms:taxonomy'], 'c6980000-0000-4000-8000-000000000001');
SELECT is((SELECT v FROM r WHERE step = 'category again'),
  '{"id": "c6980000-0000-4000-8000-000000000001", "refresh_id": null}'::jsonb, 'saving the same again has no refresh');
SELECT is(pg_temp.take_queue(), NULL, 'and queues none');
SELECT cms_save_category('q698-topic', 'Renamed', 1, ARRAY['cms:taxonomy'], 'c6980000-0000-4000-8000-000000000001', 'About');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy in 00:00:30', 'a first description is a change');
SELECT cms_save_category('q698-topic', 'Renamed', 2, ARRAY['cms:taxonomy'], 'c6980000-0000-4000-8000-000000000001', 'About');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy in 00:00:30', 'and so is another position');
INSERT INTO r SELECT 'category new', cms_save_category('q698-new', 'New', 3, ARRAY['cms:taxonomy']);
SELECT is((SELECT id::text FROM cms_categories WHERE slug = 'q698-new'), (SELECT v->>'id' FROM r WHERE step = 'category new'), 'a new category gives its id');
SELECT is(pg_temp.take_queue(), 'immediate cms:taxonomy in 00:00:30', 'and queues a refresh');
SELECT throws_ok($$SELECT cms_save_category('q698-new', 'Taken', 1, ARRAY['cms:taxonomy'], 'c6980000-0000-4000-8000-000000000001')$$,
  '23505', NULL, 'a slug that is taken is refused');
SELECT throws_ok($$SELECT cms_save_category('q698-x', 'X', 1, ARRAY['cms:taxonomy'], 'c6980000-0000-4000-8000-00000000ffff')$$,
  'P0001', 'cms_not_found', 'and so is a category that is gone');
SELECT is(pg_temp.take_queue(), NULL, 'neither queues a refresh');
INSERT INTO r SELECT 'category gone', to_jsonb(cms_delete_category('c6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy', 'cms:list:all']));
SELECT is_empty($$SELECT 1 FROM cms_categories WHERE slug = 'q698-topic'$$, 'a category is deleted');
SELECT ok(pg_temp.is_queued('category gone'), 'with a refresh');
SELECT is(pg_temp.take_queue(), 'immediate cms:taxonomy,cms:list:all in 00:00:30', 'that never serves the old copy again');
SELECT is(cms_delete_category('c6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy']), NULL, 'deleting it again has no refresh');
SELECT is(pg_temp.take_queue(), NULL, 'and queues none');

-- Tags ---------------------------------------------------------------------------
INSERT INTO r SELECT 'tag', cms_save_tag('q698-tag', 'Renamed', ARRAY['cms:taxonomy', 'cms:tag:x'], 'd6980000-0000-4000-8000-000000000001');
SELECT is((SELECT name FROM cms_tags WHERE slug = 'q698-tag'), 'Renamed', 'a tag is renamed');
SELECT ok(pg_temp.is_queued('tag'), 'and the caller gets the id of its refresh');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy,cms:tag:x in 00:00:30', 'which has the cache tags');
SELECT is(cms_save_tag('q698-tag', 'Renamed', ARRAY['cms:taxonomy'], 'd6980000-0000-4000-8000-000000000001')->'refresh_id', 'null'::jsonb, 'saving the same again has no refresh');
SELECT is(pg_temp.take_queue(), NULL, 'and queues none');
INSERT INTO r SELECT 'tag new', cms_save_tag('q698-new', 'New', ARRAY['cms:taxonomy']);
SELECT is((SELECT id::text FROM cms_tags WHERE slug = 'q698-new'), (SELECT v->>'id' FROM r WHERE step = 'tag new'), 'a new tag gives its id');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy in 00:00:30', 'and queues a refresh');
SELECT throws_ok($$SELECT cms_save_tag('q698-x', 'X', ARRAY['cms:taxonomy'], 'd6980000-0000-4000-8000-00000000ffff')$$,
  'P0001', 'cms_not_found', 'a tag that is gone is refused');

-- Merging: the tag names, and a row per live post ----------------------------------
INSERT INTO r SELECT 'merge', cms_merge_tags('d6980000-0000-4000-8000-000000000002', 'd6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy']);
SELECT is((SELECT jsonb_array_length(v) FROM r WHERE step = 'merge'), 3, 'a merge has a refresh for the tag names and for each live post');
SELECT results_eq(
  $$SELECT tags, mode, before, after FROM cms_revalidate_queue ORDER BY id LIMIT 1$$,
  $$VALUES (ARRAY['cms:taxonomy'], 'immediate', NULL::jsonb, NULL::jsonb)$$, 'the names are queued first');
SELECT results_eq(
  $$SELECT q.id, q.before, q.after FROM cms_revalidate_queue q ORDER BY 1$$,
  $$SELECT (e->>'refresh_id')::bigint, nullif(e->'before', 'null'), nullif(e->'after', 'null')
    FROM r, jsonb_array_elements(v) e WHERE step = 'merge' ORDER BY 1$$, 'every row is what the caller got, with its id');
SELECT results_eq(
  $$SELECT before->>'id', before->'tag_ids', after->'tag_ids' FROM cms_revalidate_queue WHERE after IS NOT NULL ORDER BY 1$$,
  $$VALUES
    ('e6980000-0000-4000-8000-000000000001', '["d6980000-0000-4000-8000-000000000002"]'::jsonb, '["d6980000-0000-4000-8000-000000000001"]'::jsonb),
    ('e6980000-0000-4000-8000-000000000002', '["d6980000-0000-4000-8000-000000000002"]'::jsonb, '["d6980000-0000-4000-8000-000000000001"]'::jsonb)$$,
  'a post has both tags, and a draft has no row');
SELECT is_empty($$SELECT 1 FROM cms_revalidate_queue WHERE next_attempt_at <> now() + interval '30 seconds'$$, 'all due in 30 seconds');
DELETE FROM cms_revalidate_queue;
SELECT throws_ok($$SELECT cms_merge_tags('d6980000-0000-4000-8000-000000000002', 'd6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy'])$$,
  'P0001', 'cms_not_found', 'merging a tag that is gone is refused');
SELECT is(pg_temp.take_queue(), NULL, 'and queues nothing');

SELECT isnt(cms_delete_tag('d6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy', 'cms:list:all']), NULL, 'a tag is deleted with a refresh');
SELECT is(pg_temp.take_queue(), 'immediate cms:taxonomy,cms:list:all in 00:00:30', 'that never serves the old copy again');
SELECT is(cms_delete_tag('d6980000-0000-4000-8000-000000000001', ARRAY['cms:taxonomy']), NULL, 'deleting it again has none');

-- Authors --------------------------------------------------------------------------
INSERT INTO r SELECT 'author', cms_save_author('q698-author', 'Author', '{"x": "https://x.com/a"}', ARRAY['cms:taxonomy', 'cms:author:x'],
  'b6980000-0000-4000-8000-000000000001', 'Editor', 'Bio', 'a6980000-0000-4000-8000-000000000001');
SELECT results_eq(
  $$SELECT role_title, bio, avatar_asset_id, social_links FROM cms_authors WHERE slug = 'q698-author'$$,
  $$VALUES ('Editor', 'Bio', 'a6980000-0000-4000-8000-000000000001'::uuid, '{"x": "https://x.com/a"}'::jsonb)$$, 'an author is saved');
SELECT ok(pg_temp.is_queued('author'), 'and the caller gets the id of the refresh');
SELECT is(pg_temp.take_queue(), 'stale cms:taxonomy,cms:author:x in 00:00:30', 'which has the cache tags');
SELECT cms_save_author('q698-author', 'Author', '{"x": "https://x.com/a"}', ARRAY['cms:taxonomy'],
  'b6980000-0000-4000-8000-000000000001', 'Editor', 'Bio', 'a6980000-0000-4000-8000-000000000001');
SELECT is(pg_temp.take_queue(), NULL, 'saving the same again queues none');
SELECT throws_ok($$SELECT cms_save_author('q698-x', 'X', '{}', ARRAY['cms:taxonomy'], 'b6980000-0000-4000-8000-00000000ffff')$$,
  'P0001', 'cms_not_found', 'an author who is gone is refused');
INSERT INTO r SELECT 'author new', cms_save_author('q698-new', 'New', '{}', ARRAY['cms:taxonomy']);
SELECT ok(pg_temp.is_queued('author new') AND (SELECT v->>'id' FROM r WHERE step = 'author new')
  = (SELECT id::text FROM cms_authors WHERE slug = 'q698-new'), 'a new author gives their id and that of the refresh');
DELETE FROM cms_revalidate_queue;

SELECT cms_set_author_deleted('b6980000-0000-4000-8000-000000000001', true, ARRAY['cms:taxonomy']);
SELECT is(pg_temp.take_queue(), 'immediate cms:taxonomy in 00:00:30', 'deleting an author queues a refresh');
SELECT cms_set_author_deleted('b6980000-0000-4000-8000-000000000001', true, ARRAY['cms:taxonomy']);
SELECT is(pg_temp.take_queue(), NULL, 'a second time doesn''t');
SELECT cms_set_author_deleted('b6980000-0000-4000-8000-000000000001', false, ARRAY['cms:taxonomy']);
SELECT is(pg_temp.take_queue(), 'immediate cms:taxonomy in 00:00:30', 'bringing them back does');

-- Alt texts ------------------------------------------------------------------------
INSERT INTO r SELECT 'alt', to_jsonb(cms_set_asset_alt('a6980000-0000-4000-8000-000000000001', 'After', false, ARRAY['cms:taxonomy']));
SELECT ok((SELECT alt = 'After' FROM cms_assets WHERE key = 'cms/q698/a.png') AND pg_temp.is_queued('alt'), 'an alt text is saved with a refresh');
DELETE FROM cms_revalidate_queue;
SELECT cms_set_asset_alt('a6980000-0000-4000-8000-000000000001', 'After', false, ARRAY['cms:taxonomy']);
SELECT is(pg_temp.take_queue(), NULL, 'the same alt text again queues none');

-- Who may call them ------------------------------------------------------------------
RESET ROLE;
SELECT is_empty($$
  SELECT p.proname, role FROM pg_proc p, unnest(ARRAY['anon', 'authenticated']) role
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('cms_queue_cache_tags', 'cms_save_category', 'cms_save_tag', 'cms_delete_category', 'cms_delete_tag',
      'cms_save_author', 'cms_set_author_deleted', 'cms_set_asset_alt', 'cms_merge_tags')
    AND has_function_privilege(role, p.oid, 'EXECUTE')
$$, 'visitors and signed-in users can call none of them');

SELECT * FROM finish();
ROLLBACK;
