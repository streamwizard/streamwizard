-- The old addresses of author and category pages. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

INSERT INTO cms_authors (id, slug, name) VALUES
  ('b7110000-0000-4000-8000-000000000001', 'q711-a', 'One'),
  ('b7110000-0000-4000-8000-000000000002', 'q711-other', 'Two');
INSERT INTO cms_categories (id, slug, name) VALUES
  ('c7110000-0000-4000-8000-000000000001', 'q711-a', 'One'),
  ('c7110000-0000-4000-8000-000000000002', 'q711-other', 'Two');
DELETE FROM cms_revalidate_queue;

-- Every old address, and where it goes: "a > c" is /…/q711-a to the page now at q711-c.
CREATE FUNCTION pg_temp.redirects(p_type text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s > %s', substr(r.old_slug, 6), substr(coalesce(a.slug, c.slug), 6)), ', ' ORDER BY r.old_slug), '')
  FROM cms_page_redirects r
  LEFT JOIN cms_authors a ON a.id = r.author_id
  LEFT JOIN cms_categories c ON c.id = r.category_id
  WHERE r.type = p_type AND r.old_slug LIKE 'q711-%';
$$;
-- Saves author or category n the way web-admin does, a new one without n, and gives the old addresses after it.
CREATE FUNCTION pg_temp.author(p_slug text, p_n int DEFAULT NULL, p_name text DEFAULT 'Name') RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM cms_save_author(p_slug, p_name, '{}', ARRAY['cms:taxonomy'], ('b7110000-0000-4000-8000-00000000000' || p_n)::uuid);
  RETURN pg_temp.redirects('author');
END;
$$;
CREATE FUNCTION pg_temp.category(p_slug text, p_n int DEFAULT NULL, p_name text DEFAULT 'Name') RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM cms_save_category(p_slug, p_name, 0, ARRAY['cms:taxonomy'], ('c7110000-0000-4000-8000-00000000000' || p_n)::uuid);
  RETURN pg_temp.redirects('category');
END;
$$;
CREATE FUNCTION pg_temp.set_deleted(p_n int, p_deleted boolean) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM cms_set_author_deleted(('b7110000-0000-4000-8000-00000000000' || p_n)::uuid, p_deleted, ARRAY['cms:taxonomy']);
  RETURN pg_temp.redirects('author');
END;
$$;
CREATE FUNCTION pg_temp.take_modes() RETURNS text LANGUAGE sql AS $$
  WITH gone AS (DELETE FROM cms_revalidate_queue RETURNING id, mode) SELECT string_agg(mode, ', ' ORDER BY id) FROM gone;
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO anon, authenticated, service_role;
SET LOCAL ROLE service_role;

-- Renamed, twice, and back -----------------------------------------------------
SELECT is(pg_temp.redirects('author') || pg_temp.redirects('category'), '', 'a page that never moved has no redirect');
SELECT is(pg_temp.author('q711-b', 1), 'a > b', 'an author''s old address redirects');
SELECT is(pg_temp.redirects('category'), '', 'and that of the category with the same slug doesn''t');
SELECT is(pg_temp.author('q711-c', 1), 'a > c, b > c', 'after a second new slug both go straight to the current one');
SELECT is(pg_temp.author('q711-a', 1), 'b > a, c > a', 'back at an earlier slug, that one is a page again');
SELECT is(pg_temp.author('q711-a', 1, 'Capitals'), 'b > a, c > a', 'another name with the same slug changes nothing');
SELECT is(pg_temp.category('q711-b', 1), 'a > b', 'a category''s old address redirects');
SELECT is(pg_temp.category('q711-c', 1), 'a > c, b > c', 'straight to the current one too');
SELECT is(pg_temp.category('q711-a', 1), 'b > a, c > a', 'and back again');
SELECT throws_ok($$SELECT pg_temp.author('Q711-a', 1)$$, '23514', NULL, 'a slug can''t differ in capitals only: it has none');

-- In use again -----------------------------------------------------------------
SELECT is(pg_temp.author('q711-b', 2), 'c > a, other > b', 'an old address goes to the author who takes it');
SELECT is(pg_temp.author('q711-d', 2), 'b > d, c > a, other > d', 'and follows that one when they move on');
SELECT is(pg_temp.author('q711-c'), 'b > d, other > d', 'a new author takes an old address over as well');
SELECT is(pg_temp.category('q711-b', 2), 'c > a, other > b', 'the same for a category');
SELECT is(pg_temp.category('q711-d', 2), 'b > d, c > a, other > d', 'that moves on');
SELECT is(pg_temp.category('q711-c'), 'b > d, other > d', 'and a new one');
SELECT throws_ok($$SELECT pg_temp.author('q711-c', 2)$$, '23505', NULL, 'an address that is in use can''t be taken');
SELECT is(pg_temp.redirects('author'), 'b > d, other > d', 'and trying leaves the redirects alone');

-- Deleted authors come back, and until then nobody sees where they were ----------
SELECT is(pg_temp.set_deleted(2, true), 'b > d, d > d, other > d', 'a deleted author keeps their addresses');
SET LOCAL ROLE anon;
SELECT is_empty($$SELECT 1 FROM cms_page_redirects WHERE type = 'author' AND old_slug LIKE 'q711-%'$$, 'but visitors get none of them');
SELECT is((SELECT count(*)::int FROM cms_page_redirects WHERE type = 'category' AND old_slug LIKE 'q711-%'), 2, 'visitors do get those of categories');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.author('q711-e', 2), 'b > e, d > e, other > e', 'a new slug while deleted goes for the old addresses too');
SELECT is(pg_temp.author('q711-f', 2), 'b > f, d > f, other > f', 'and one that never was a page isn''t kept');
SELECT is(pg_temp.author('q711-d'), 'b > f, other > f', 'someone else can take the address in between');
SELECT is(pg_temp.set_deleted(2, false), 'b > f, other > f', 'a restored author has the rest back');
SET LOCAL ROLE anon;
SELECT results_eq(
  $$SELECT r.old_slug, a.slug FROM cms_page_redirects r JOIN cms_authors a ON a.id = r.author_id WHERE r.old_slug LIKE 'q711-%' ORDER BY 1$$,
  $$VALUES ('q711-b', 'q711-f'), ('q711-other', 'q711-f')$$, 'and visitors are sent on again');
RESET ROLE;

-- Gone for good ------------------------------------------------------------------
SELECT cms_delete_category('c7110000-0000-4000-8000-000000000002', ARRAY['cms:taxonomy']);
SELECT is(pg_temp.redirects('category'), '', 'a deleted category leaves no redirect behind');
DELETE FROM cms_authors WHERE id = 'b7110000-0000-4000-8000-000000000002';
SELECT is(pg_temp.redirects('author'), '', 'and neither does an author whose row is deleted');

-- The refresh ----------------------------------------------------------------------
DELETE FROM cms_revalidate_queue;
SET LOCAL ROLE service_role;
SELECT is(cms_save_author('q711-m', 'Moved', '{}', ARRAY['cms:taxonomy'], 'b7110000-0000-4000-8000-000000000001')->>'mode', 'immediate', 'a new slug never serves the old copy again');
SELECT is(cms_save_author('q711-m', 'Renamed', '{}', ARRAY['cms:taxonomy'], 'b7110000-0000-4000-8000-000000000001')->>'mode', 'stale', 'a new name can');
SELECT is(cms_save_category('q711-m', 'Moved', 0, ARRAY['cms:taxonomy'], 'c7110000-0000-4000-8000-000000000001')->>'mode', 'immediate', 'the same for a category that moves');
SELECT is(cms_save_category('q711-m', 'Renamed', 0, ARRAY['cms:taxonomy'], 'c7110000-0000-4000-8000-000000000001')->>'mode', 'stale', 'and one that gets another name');
SELECT is(pg_temp.take_modes(), 'immediate, stale, immediate, stale', 'the queued refreshes say the same');

-- Who may do what --------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok($$DELETE FROM cms_page_redirects$$, '42501', NULL, 'visitors can''t change a redirect');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$UPDATE cms_page_redirects SET old_slug = 'q711-x'$$, '42501', NULL, 'signed-in users can''t either');
RESET ROLE;
SELECT throws_ok($$INSERT INTO cms_page_redirects (type, old_slug, category_id) VALUES ('author', 'q711-x', 'c7110000-0000-4000-8000-000000000001')$$,
  '23514', NULL, 'an author''s address can''t point at a category');
SELECT ok(NOT has_function_privilege('anon', 'public.cms_keep_page_address()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.cms_keep_page_address()', 'EXECUTE'), 'nobody calls the trigger function');

SELECT * FROM finish();
ROLLBACK;
