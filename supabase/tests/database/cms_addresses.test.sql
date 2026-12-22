-- The address of a post that comes off the site. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

INSERT INTO cms_authors (id, slug, name) VALUES ('b8000000-0000-4000-8000-000000000001', 'pgtap-address', 'Author');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e8000000-0000-4000-8000-000000000001', 'blog', 'Unpublished', 'pgtap-old-a'),
  ('e8000000-0000-4000-8000-000000000002', 'guide', 'Trashed', 'pgtap-old-b'),
  ('e8000000-0000-4000-8000-000000000003', 'blog', 'Never public', 'pgtap-never'),
  ('e8000000-0000-4000-8000-000000000004', 'blog', 'Newcomer', 'pgtap-old-a');
INSERT INTO cms_content_authors (content_id, author_id)
  SELECT id, 'b8000000-0000-4000-8000-000000000001' FROM cms_content WHERE id::text LIKE 'e8000000-%';

CREATE FUNCTION pg_temp.redirects() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(type || '/' || old_slug || ' ' || right(content_id::text, 1), ', ' ORDER BY old_slug), '')
  FROM cms_slug_redirects WHERE old_slug LIKE 'pgtap-%';
$$;
CREATE FUNCTION pg_temp.act(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN pg_temp.redirects(); END;
$$;

SELECT cms_publish('e8000000-0000-4000-8000-000000000001', NULL, NULL);
SELECT cms_publish('e8000000-0000-4000-8000-000000000002', NULL, NULL);
SELECT is(pg_temp.redirects(), '', 'a live post has no redirect');

-- Unpublish, rename, publish ------------------------------------------------
SELECT is(
  pg_temp.act($$SELECT cms_unpublish('e8000000-0000-4000-8000-000000000001', NULL, NULL, 'draft')$$),
  'blog/pgtap-old-a 1', 'unpublishing keeps the address');
SET LOCAL ROLE anon;
SELECT is_empty($$SELECT 1 FROM cms_slug_redirects WHERE old_slug LIKE 'pgtap-%'$$, 'visitors get no redirect to a post that is off the site');
RESET ROLE;
UPDATE cms_content SET slug = 'pgtap-new-a' WHERE id = 'e8000000-0000-4000-8000-000000000001';
SELECT cms_publish('e8000000-0000-4000-8000-000000000001', NULL, NULL);
SET LOCAL ROLE anon;
SELECT results_eq(
  $$SELECT p.slug FROM cms_slug_redirects r JOIN cms_content_published p USING (content_id) WHERE r.type = 'blog' AND r.old_slug = 'pgtap-old-a'$$,
  ARRAY['pgtap-new-a'], 'after publishing under a new slug the old URL redirects');
RESET ROLE;

-- Archive goes the same way, and the same slug again needs no redirect -------
SELECT is(
  pg_temp.act($$SELECT cms_unpublish('e8000000-0000-4000-8000-000000000001', NULL, NULL, 'archived')$$),
  'blog/pgtap-new-a 1, blog/pgtap-old-a 1', 'archiving keeps the address too');
SELECT is(
  pg_temp.act($$SELECT cms_publish('e8000000-0000-4000-8000-000000000001', NULL, NULL)$$),
  'blog/pgtap-old-a 1', 'published at the same slug again, it is a page and not a redirect');

-- Trash, restore, rename, publish --------------------------------------------
SELECT is(
  pg_temp.act($$SELECT cms_trash('e8000000-0000-4000-8000-000000000002', NULL, NULL)$$),
  'blog/pgtap-old-a 1, guide/pgtap-old-b 2', 'trashing a live post keeps the address');
UPDATE cms_content SET deleted_at = NULL, slug = 'pgtap-new-b' WHERE id = 'e8000000-0000-4000-8000-000000000002';
SELECT is(
  pg_temp.act($$SELECT cms_publish('e8000000-0000-4000-8000-000000000002', NULL, NULL)$$),
  'blog/pgtap-old-a 1, guide/pgtap-old-b 2', 'and it redirects after a restore and a new slug');
SELECT is(
  pg_temp.act($$SELECT cms_trash('e8000000-0000-4000-8000-000000000003', NULL, NULL)$$),
  'blog/pgtap-old-a 1, guide/pgtap-old-b 2', 'trashing a draft that was never public writes nothing');

-- Another post at the old address --------------------------------------------
SELECT is(
  pg_temp.act($$SELECT cms_publish('e8000000-0000-4000-8000-000000000004', NULL, NULL)$$),
  'guide/pgtap-old-b 2', 'a post that goes live at an old address takes it over');

-- Deleted for good -----------------------------------------------------------
SELECT is(
  pg_temp.act($$DELETE FROM cms_content WHERE id IN ('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000004')$$),
  '', 'a deleted post leaves no redirect behind');

SELECT * FROM finish();
ROLLBACK;
