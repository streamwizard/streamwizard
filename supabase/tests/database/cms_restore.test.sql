-- What restoring a version brings back. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO cms_authors (id, slug, name) VALUES ('b7000000-0000-4000-8000-000000000001', 'pgtap-restore', 'Author');
INSERT INTO cms_tags (id, slug, name) VALUES ('d7000000-0000-4000-8000-000000000001', 'pgtap-restore', 'Gone soon');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e7700000-0000-4000-8000-000000000001', 'blog', '', 'pgtap-first'),
  ('e7700000-0000-4000-8000-000000000002', 'blog', 'Taker', 'pgtap-free'),
  ('e7700000-0000-4000-8000-000000000003', 'blog', 'Binned', 'pgtap-binned');
INSERT INTO cms_content_authors (content_id, author_id) VALUES ('e7700000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000001');

-- A version with every setting on, then a draft with every one off.
SELECT cms_save_draft('e7700000-0000-4000-8000-000000000001', NULL, NULL, '{
  "title": "Old title", "summary": "Old summary", "seo_title": "Old SEO title", "slug": "pgtap-old", "canonical_url": "https://example.com/a",
  "noindex": true, "is_featured": true, "pinned_rank": 3, "comments_enabled": false
}', NULL, ARRAY['b7000000-0000-4000-8000-000000000001']::uuid[], NULL, ARRAY['d7000000-0000-4000-8000-000000000001']::uuid[],
  ARRAY['e7700000-0000-4000-8000-000000000002', 'e7700000-0000-4000-8000-000000000003']::uuid[], 'manual');
CREATE TEMP TABLE v AS SELECT id FROM cms_revisions WHERE content_id = 'e7700000-0000-4000-8000-000000000001';

CREATE FUNCTION pg_temp.now_different() RETURNS void LANGUAGE sql AS $$
  SELECT cms_save_draft('e7700000-0000-4000-8000-000000000001', NULL, NULL, '{
    "title": "New title", "summary": null, "seo_title": null, "slug": "pgtap-new", "canonical_url": null,
    "noindex": false, "is_featured": false, "pinned_rank": null, "comments_enabled": true
  }', NULL, '{}', NULL, NULL, NULL, 'manual');
$$;
CREATE FUNCTION pg_temp.settings() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', slug, coalesce(canonical_url, '-'), noindex, is_featured, coalesce(pinned_rank::text, '-'), comments_enabled)
  FROM cms_content WHERE id = 'e7700000-0000-4000-8000-000000000001';
$$;
CREATE FUNCTION pg_temp.restore(VARIADIC p_settings text[] DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_restore_revision('e7700000-0000-4000-8000-000000000001', NULL, NULL, (SELECT id FROM v), p_settings);
$$;
CREATE TEMP TABLE r (v jsonb);

-- Content only, also for a call without the settings --------------------------
SELECT pg_temp.now_different();
DELETE FROM cms_tags WHERE id = 'd7000000-0000-4000-8000-000000000001';
UPDATE cms_content SET deleted_at = now() WHERE id = 'e7700000-0000-4000-8000-000000000003';
INSERT INTO r SELECT cms_restore_revision('e7700000-0000-4000-8000-000000000001', NULL,
  (SELECT lock_version FROM cms_content WHERE id = 'e7700000-0000-4000-8000-000000000001'), (SELECT id FROM v));
SELECT results_eq(
  $$SELECT title, summary, seo_title FROM cms_content WHERE id = 'e7700000-0000-4000-8000-000000000001'$$,
  $$VALUES ('Old title', 'Old summary', 'Old SEO title')$$, 'the content is back');
SELECT is((SELECT count(*)::int FROM cms_content_authors WHERE content_id = 'e7700000-0000-4000-8000-000000000001'), 1, 'and so is the byline');
SELECT is(pg_temp.settings(), 'pgtap-new - f f - t', 'the settings stay as they are');
SELECT ok((SELECT v ? 'lock_version' AND v ? 'updated_at' FROM r), 'it returns what a save returns');
SELECT is((SELECT v->'left_out' FROM r), '{"tag_ids": ["d7000000-0000-4000-8000-000000000001"]}'::jsonb, 'with the tag that was deleted since');
SELECT is((SELECT v->'slug_taken_by' FROM r), 'null'::jsonb, 'and no word about the address');
SELECT results_eq(
  $$SELECT related_id FROM cms_related_content WHERE content_id = 'e7700000-0000-4000-8000-000000000001'$$,
  $$VALUES ('e7700000-0000-4000-8000-000000000002'::uuid)$$, 'a related post in the trash is left out');

-- With settings, all or some --------------------------------------------------
SELECT pg_temp.now_different();
SELECT pg_temp.restore('noindex');
SELECT is(pg_temp.settings(), 'pgtap-new - t f - t', 'one setting that was asked for');
SELECT pg_temp.now_different();
SELECT is(pg_temp.restore('slug', 'canonical_url', 'noindex', 'is_featured', 'pinned_rank', 'comments_enabled')->'slug_taken_by', 'null'::jsonb, 'the address is free');
SELECT is(pg_temp.settings(), 'pgtap-old https://example.com/a t t 3 f', 'all of them');
SELECT throws_like($$SELECT pg_temp.restore('status')$$, 'cms_invalid: unknown setting%', 'nothing else can be asked for');

-- The address is someone else's now --------------------------------------------
SELECT pg_temp.now_different();
UPDATE cms_content SET slug = 'pgtap-old' WHERE id = 'e7700000-0000-4000-8000-000000000002';
SELECT is(pg_temp.restore('slug')->>'slug_taken_by', NULL, 'another draft with the address doesn''t count');
SELECT pg_temp.now_different();
UPDATE cms_content SET status = 'scheduled', publish_at = now() + interval '1 day' WHERE id = 'e7700000-0000-4000-8000-000000000002';
SELECT is(pg_temp.restore('slug')->>'slug_taken_by', 'Taker', 'a scheduled post does');
SELECT cms_publish('e7700000-0000-4000-8000-000000000002', NULL, NULL);
SELECT pg_temp.now_different();
SELECT is(pg_temp.restore('slug', 'noindex')->>'slug_taken_by', 'Taker', 'and so does a live one');
SELECT is(pg_temp.settings(), 'pgtap-new - t f - t', 'the draft keeps its own address, the other setting is back');
SELECT is((SELECT title FROM cms_content WHERE id = 'e7700000-0000-4000-8000-000000000001'), 'Old title', 'and so is the content');

-- Refusals and the draft it replaces ---------------------------------------------
SELECT throws_ok(
  $$SELECT cms_restore_revision('e7700000-0000-4000-8000-000000000001', NULL, 0, (SELECT id FROM v))$$,
  'P0001', 'cms_conflict', 'a stale lock version is refused');
SELECT throws_ok(
  $$SELECT cms_restore_revision('e7700000-0000-4000-8000-000000000002', NULL, NULL, (SELECT id FROM v))$$,
  'P0001', 'cms_not_found', 'a version of another post is refused');
SELECT pg_temp.now_different();
SELECT cms_save_draft('e7700000-0000-4000-8000-000000000001', NULL, NULL, '{"title": "Just typed"}');
SELECT pg_temp.restore();
SELECT is(
  (SELECT count(*)::int FROM cms_revisions WHERE kind = 'restore' AND snapshot->>'title' = 'Just typed'), 1,
  'the draft it replaces is kept');
SELECT is(has_function_privilege('authenticated', 'cms_restore_revision(uuid, uuid, integer, uuid, text[])', 'execute'), false, 'signed-in users cannot restore');
SELECT is(has_function_privilege('service_role', 'cms_restore_revision(uuid, uuid, integer, uuid, text[])', 'execute'), true, 'the server can');

SELECT * FROM finish();
ROLLBACK;
