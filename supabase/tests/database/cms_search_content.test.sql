-- Searching posts: what matches, in what order, and what is left out. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(47);

-- The slugs of a search's results, in order. Only this test's posts, and as the role web-admin uses.
CREATE FUNCTION pg_temp.found(
  p_query text, p_type text DEFAULT NULL, p_status text DEFAULT NULL, p_review text DEFAULT NULL, p_author uuid DEFAULT NULL,
  p_category uuid DEFAULT NULL, p_trash boolean DEFAULT false, p_sort text DEFAULT 'relevance'
) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(c.slug ORDER BY r.place), '{}')
  FROM (
    SELECT s.id, row_number() OVER () AS place
    FROM public.cms_search_content(p_query, p_type, p_status, p_review, p_author, p_category, p_trash, p_sort, 100) s
  ) r
  JOIN public.cms_content c ON c.id = r.id
  WHERE c.id::text LIKE 'e679%';
$$;

INSERT INTO cms_authors (id, slug, name) VALUES
  ('b6790000-0000-4000-8000-000000000001', 'search-zoe', 'Zoë Quibble'),
  ('b6790000-0000-4000-8000-000000000002', 'search-sam', 'Sam');
INSERT INTO cms_categories (id, slug, name) VALUES ('c6790000-0000-4000-8000-000000000001', 'search-topic', 'Hardwarehoek');
INSERT INTO cms_tags (id, slug, name) VALUES ('d6790000-0000-4000-8000-000000000001', 'search-tag', 'Tagalicious');
INSERT INTO cms_content (id, type, title, slug, excerpt, body_text, updated_at) VALUES
  ('e6790000-0000-4000-8000-000000000001', 'blog', 'Livestream instellingen', 'live-post', 'Een quokkasamenvatting.', 'Open settings.json first.' || E'\n' || 'Then restart StreamWizard.', '2026-01-01'),
  ('e6790000-0000-4000-8000-000000000002', 'blog', 'Über die Größe', 'groesse', NULL, 'Cafés and more cafés.', '2026-01-02'),
  ('e6790000-0000-4000-8000-000000000003', 'guide', 'A guide', 'the-guide', NULL, 'Intro without the word.', '2026-01-03'),
  ('e6790000-0000-4000-8000-000000000004', 'blog', 'Signs', 'signs', NULL, 'It is 100% done, in C:\obs with my_scene_name.', '2026-01-04'),
  ('e6790000-0000-4000-8000-000000000005', 'blog', 'No signs', 'no-signs', NULL, 'It is 100 done, in C:/obs with my-scene-name.', '2026-01-05'),
  ('e6790000-0000-4000-8000-000000000006', 'blog', 'Trashed livestream', 'trashed', NULL, 'Gone, with settings.json.', '2026-01-06'),
  ('e6790000-0000-4000-8000-000000000007', 'blog', 'Wombat', 'rank-title', NULL, 'Nothing else.', '2026-01-01'),
  ('e6790000-0000-4000-8000-000000000008', 'blog', 'Rank by slug', 'the-wombat', NULL, 'Nothing else.', '2026-01-02'),
  ('e6790000-0000-4000-8000-000000000009', 'blog', 'Rank by excerpt', 'rank-excerpt', 'About a wombat.', 'Nothing else.', '2026-01-03'),
  ('e6790000-0000-4000-8000-000000000010', 'blog', 'Rank by text', 'rank-text', NULL, 'Here is a wombat.', '2026-01-04'),
  ('e6790000-0000-4000-8000-000000000011', 'blog', 'Untouched draft', '', NULL, '', '2026-01-05');
UPDATE cms_content SET deleted_at = now() WHERE slug = 'trashed';
INSERT INTO cms_guide_sections (content_id, position, title, anchor, body_text) VALUES
  ('e6790000-0000-4000-8000-000000000003', 0, 'First steps', 'first-steps', 'Nothing here, it doesn’t matter.'),
  ('e6790000-0000-4000-8000-000000000003', 1, 'Audio zebramixer', 'audio', 'Some words.' || E'\n' || 'Turn on the axolotl filter.'),
  ('e6790000-0000-4000-8000-000000000003', 2, 'Long', 'long', repeat('… ', 100) || E'\n' || repeat('before ', 30) || 'the numbat is here ' || repeat('after ', 40));
INSERT INTO cms_content_authors (content_id, author_id)
SELECT id, 'b6790000-0000-4000-8000-000000000002' FROM cms_content WHERE id::text LIKE 'e679%';
INSERT INTO cms_content_authors (content_id, author_id, position) VALUES
  ('e6790000-0000-4000-8000-000000000001', 'b6790000-0000-4000-8000-000000000001', 1);
INSERT INTO cms_content_categories (content_id, category_id) VALUES
  ('e6790000-0000-4000-8000-000000000001', 'c6790000-0000-4000-8000-000000000001');
INSERT INTO cms_content_tags (content_id, tag_id) VALUES
  ('e6790000-0000-4000-8000-000000000001', 'd6790000-0000-4000-8000-000000000001');
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- What matches -------------------------------------------------------------------
SELECT is(pg_temp.found('stream wizard json'), '{live-post}', 'parts of words, in the title and in the text');
SELECT is(pg_temp.found('LIVESTREAM Json'), '{live-post}', 'capitals don''t matter');
SELECT is(pg_temp.found('uber grosse'), '{groesse}', 'a search without accents finds words that have them');
SELECT is(pg_temp.found('Größe café'), '{groesse}', 'and one with accents finds them too');
SELECT is(pg_temp.found('livestream wombat'), '{}', 'every word has to match');
SELECT is(pg_temp.found('quokka'), '{live-post}', 'the excerpt');
SELECT is(pg_temp.found('tagalicious'), '{live-post}', 'a tag');
SELECT is(pg_temp.found('hardware'), '{live-post}', 'a category');
SELECT is(pg_temp.found('zoe quibble'), '{live-post}', 'an author');
SELECT is(pg_temp.found('axolotl'), '{the-guide}', 'the text of a guide section');
SELECT is(pg_temp.found('zebra'), '{the-guide}', 'the title of a guide section');
SELECT is(pg_temp.found('doesn''t matter'), '{the-guide}', 'a straight quote finds a curly one');
SELECT is(pg_temp.found('doesn’t matter'), '{the-guide}', 'and a curly one finds it too');

-- Nothing is a wildcard ----------------------------------------------------------
SELECT is(pg_temp.found('100%'), '{signs}', 'a percent sign');
SELECT is(pg_temp.found('my_scene'), '{signs}', 'an underscore');
SELECT is(pg_temp.found('C:\obs'), '{signs}', 'a backslash');
SELECT is(pg_temp.found('axo%'), '{}', 'a percent sign doesn''t stand for any text');

-- Links, old addresses and ids ---------------------------------------------------
RESET ROLE;
SELECT cms_publish('e6790000-0000-4000-8000-000000000002', NULL, NULL, false);
UPDATE cms_content SET slug = 'size' WHERE slug = 'groesse';
SET LOCAL ROLE service_role;
SELECT is(pg_temp.found('https://example.com/blog/groesse'), '{size}', 'the live address, after the draft''s slug changed');
SELECT is(pg_temp.found('https://example.com/blog/size/?ref=x#top'), '{size}', 'the draft''s own address, with what a browser adds to it');
RESET ROLE;
SELECT cms_publish('e6790000-0000-4000-8000-000000000002', NULL, NULL, false);
UPDATE cms_content SET slug = 'groesse' WHERE slug = 'size';
SELECT cms_publish('e6790000-0000-4000-8000-000000000002', NULL, NULL, false);
SET LOCAL ROLE service_role;
SELECT is(pg_temp.found('https://example.com/blog/size'), '{groesse}', 'an old address');
SELECT is(pg_temp.found('Size'), '{groesse}', 'an old slug');
SELECT is(pg_temp.found('https://admin.example.com/content/e6790000-0000-4000-8000-000000000003/revisions'), '{the-guide}', 'an editor link');
SELECT is((pg_temp.found('signs'))[1], 'signs', 'an exact slug comes first');
SELECT is(pg_temp.found('?'), '{}', 'an empty address doesn''t find a post without a slug');

-- Order --------------------------------------------------------------------------
SELECT is(pg_temp.found('wombat'), '{rank-title,the-wombat,rank-excerpt,rank-text}', 'title, slug, excerpt, text');
SELECT is(pg_temp.found('wombat', p_sort => 'updated'), '{rank-text,rank-excerpt,the-wombat,rank-title}', 'last edited, when asked for');
SELECT is(pg_temp.found('rank by', p_sort => 'title'), '{rank-excerpt,the-wombat,rank-text}', 'by title, when asked for');
SELECT is(
  (SELECT array_agg(total || ' ' || (SELECT slug FROM cms_content c WHERE c.id = s.id)) FROM cms_search_content('wombat', p_limit => 2, p_offset => 1) s),
  '{4 the-wombat,4 rank-excerpt}', 'a page, with the total of all pages');

-- The text around it -------------------------------------------------------------
SELECT results_eq(
  $$SELECT section_title, snippet FROM cms_search_content('axolotl')$$,
  $$VALUES ('Audio zebramixer', 'Turn on the axolotl filter.')$$, 'the line it is on and the section that line is in');
SELECT results_eq(
  $$SELECT section_title, snippet FROM cms_search_content('zebramixer')$$,
  $$VALUES ('Audio zebramixer', NULL::text)$$, 'only the section, when only its title matches');
SELECT results_eq(
  $$SELECT section_title, snippet FROM cms_search_content('restart wizard')$$,
  $$VALUES (NULL::text, 'Then restart StreamWizard.')$$, 'the line with the most of the words');
SELECT results_eq(
  $$SELECT section_title, snippet FROM cms_search_content('tagalicious')$$,
  $$VALUES (NULL::text, NULL::text)$$, 'nothing, when the text doesn''t match');
SELECT matches((SELECT snippet FROM cms_search_content('numbat')), '^…before .*the numbat is here .*…$', 'a piece of a long line, cut between words');
SELECT cmp_ok((SELECT length(snippet) FROM cms_search_content('numbat')), '<=', 182, 'and never the whole line');

-- Trash and filters --------------------------------------------------------------
SELECT is(pg_temp.found('livestream'), '{live-post}', 'a trashed post is left out');
SELECT is(pg_temp.found('livestream', p_trash => true), '{trashed}', 'the trash has only trashed posts');
SELECT is(pg_temp.found('livestream', p_type => 'guide'), '{}', 'the type filter');
SELECT is(pg_temp.found('e', p_status => 'published'), '{groesse}', 'the status filter');
SELECT is(pg_temp.found('', p_author => 'b6790000-0000-4000-8000-000000000001'), '{live-post}', 'the author filter, without a search');
SELECT is(pg_temp.found('', p_category => 'c6790000-0000-4000-8000-000000000001'), '{live-post}', 'the category filter');
RESET ROLE;
UPDATE cms_content SET review_state = 'requested' WHERE slug IN ('signs', 'groesse');
UPDATE cms_content SET schedule_error = 'network' WHERE slug = 'live-post';
UPDATE cms_content SET draft_saved_at = now() - interval '1 minute' WHERE slug = 'groesse';
SET LOCAL ROLE service_role;
SELECT is(pg_temp.found('done', p_review => 'requested'), '{signs}', 'the review filter');
SELECT is(pg_temp.found('e', p_status => 'schedule_failed'), '{live-post}', 'posts whose schedule failed');

-- Changed since publish: draft_saved_at against the live copy, like the badge ----
SELECT is(pg_temp.found('', p_status => 'changed'), '{}', 'a review is not a change, and a draft was never published');
RESET ROLE;
UPDATE cms_content SET draft_saved_at = now() + interval '1 minute' WHERE slug IN ('groesse', 'signs');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.found('', p_status => 'changed'), '{groesse}', 'a live post edited after it was published is');
RESET ROLE;

-- Who may call it ----------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', p.oid, 'EXECUTE'), 'anon can''t search') FROM pg_proc p WHERE p.proname = 'cms_search_content';
SELECT ok(NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'), 'a signed-in user can''t either') FROM pg_proc p WHERE p.proname = 'cms_search_content';
SELECT ok(has_function_privilege('service_role', p.oid, 'EXECUTE'), 'web-admin''s server can') FROM pg_proc p WHERE p.proname = 'cms_search_content';

SELECT * FROM finish();
ROLLBACK;
