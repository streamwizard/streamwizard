-- Which posts link to a post, on the site and in drafts. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

-- One link in a paragraph, and that paragraph in a body.
CREATE FUNCTION pg_temp.para(href text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(
    jsonb_build_object('type', 'text', 'text', 'Read ' || href),
    jsonb_build_object('type', 'text', 'text', 'this', 'marks', jsonb_build_array(
      jsonb_build_object('type', 'bold'),
      jsonb_build_object('type', 'link', 'attrs', jsonb_build_object('href', href))))))
$$;
CREATE FUNCTION pg_temp.doc(VARIADIC blocks jsonb[] DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', to_jsonb(blocks))
$$;
CREATE FUNCTION pg_temp.post(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('e6760000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- What web-admin passes: CONTENT_BASE_PATHS and the host of the site.
CREATE FUNCTION pg_temp.linked(n int, host text DEFAULT 'site.test') RETURNS SETOF record LANGUAGE sql AS $$
  SELECT f.title, f.live_link, f.draft_link, f.live_related, f.draft_related
  FROM public.cms_linked_from(pg_temp.post(n),
    '{"blog": "/blog", "guide": "/guides", "challenge": "/minecraft-challenges"}', host) f
$$;
CREATE FUNCTION pg_temp.titles(n int, host text DEFAULT 'site.test') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(title, ', ' ORDER BY title), '')
  FROM pg_temp.linked(n, host) AS t(title text, a boolean, b boolean, c boolean, d boolean)
$$;

INSERT INTO cms_authors (id, slug, name) VALUES ('b6760000-0000-4000-8000-000000000001', 'linked-author', 'Linked author');
INSERT INTO cms_content (id, type, title, slug, body, challenge) VALUES
  (pg_temp.post(1), 'guide', 'Target', 'lf-target', pg_temp.doc(pg_temp.para('/guides/lf-target#step')), NULL),
  (pg_temp.post(2), 'blog', 'Body', 'lf-body', pg_temp.doc(pg_temp.para('/guides/lf-target')), NULL),
  (pg_temp.post(3), 'guide', 'Section', 'lf-section', pg_temp.doc(), NULL),
  (pg_temp.post(4), 'blog', 'Table', 'lf-table', pg_temp.doc(jsonb_build_object('type', 'table', 'content', jsonb_build_array(
    jsonb_build_object('type', 'tableRow', 'content', jsonb_build_array(
      jsonb_build_object('type', 'tableCell', 'content', jsonb_build_array(pg_temp.para('/guides/lf-target?from=table')))))))), NULL),
  (pg_temp.post(5), 'blog', 'Full address', 'lf-full', pg_temp.doc(pg_temp.para('https://Site.test/guides/lf-target/#setup')), NULL),
  (pg_temp.post(6), 'blog', 'Similar', 'lf-similar', pg_temp.doc(
    pg_temp.para('/guides/lf-target-two'), pg_temp.para('/guides/my-lf-target'), pg_temp.para('/blog/lf-target'),
    pg_temp.para('/guides/lf-target/more'), pg_temp.para('https://other.test/guides/lf-target'),
    pg_temp.para('https://other.test/?to=/guides/lf-target')), NULL),
  (pg_temp.post(7), 'blog', 'Plain text', 'lf-text',
    '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "See [it](/guides/lf-target)"}]}]}', NULL),
  (pg_temp.post(8), 'challenge', 'Challenge block', 'lf-challenge',
    '{"type": "doc", "content": [{"type": "challengeQuickStart", "attrs": {"steps": [{"title": "Start", "body": "Read [`the` guide](/guides/lf-target) first."}]}}]}',
    '{"release_slug": "lf", "loader": "paper", "minecraft_version": "26.4.1", "links": {}, "commands": [], "settings": []}'),
  (pg_temp.post(9), 'challenge', 'Challenge code', 'lf-code',
    '{"type": "doc", "content": [{"type": "challengeQuickStart", "attrs": {"steps": [{"title": "Start", "body": "Type `[x](/guides/lf-target)`."}]}}]}',
    '{"release_slug": "lf", "loader": "paper", "minecraft_version": "26.4.1", "links": {}, "commands": [], "settings": []}'),
  (pg_temp.post(10), 'blog', 'Related', 'lf-related', pg_temp.doc(), NULL),
  (pg_temp.post(11), 'blog', 'In the trash', 'lf-trashed', pg_temp.doc(pg_temp.para('/guides/lf-target')), NULL),
  (pg_temp.post(12), 'guide', 'Never live', 'lf-draft', pg_temp.doc(), NULL),
  (pg_temp.post(13), 'blog', 'To the draft', 'lf-to-draft', pg_temp.doc(pg_temp.para('/guides/lf-draft')), NULL);
INSERT INTO cms_guide_sections (content_id, position, title, anchor, body) VALUES
  (pg_temp.post(3), 0, 'First', 'first', pg_temp.doc()),
  (pg_temp.post(3), 1, 'Second', 'second', pg_temp.doc(pg_temp.para('/guides/lf-target#step-2')));
INSERT INTO cms_related_content (content_id, related_id) VALUES (pg_temp.post(10), pg_temp.post(1));
UPDATE cms_content SET deleted_at = now() WHERE id = pg_temp.post(11);
INSERT INTO cms_content_authors (content_id, author_id)
SELECT id, 'b6760000-0000-4000-8000-000000000001' FROM cms_content WHERE slug LIKE 'lf-%';

-- Drafts only --------------------------------------------------------------------
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;
SELECT is(pg_temp.titles(1), 'Body, Challenge block, Full address, Related, Section, Table',
  'a body, a section, a table cell, a full address, a challenge step and Related count; the post itself, other addresses, plain text and the trash do not');
RESET ROLE;
SELECT results_eq(
  $$SELECT * FROM pg_temp.linked(1) AS t(title text, a boolean, b boolean, c boolean, d boolean) WHERE title IN ('Body', 'Related')$$,
  $$VALUES ('Body', false, true, false, false), ('Related', false, false, false, true)$$,
  'nothing is live yet, and Related is told apart from a link');
SELECT is(pg_temp.titles(1, NULL), 'Body, Challenge block, Related, Section, Table',
  'without the host of the site, full addresses are left out');

-- On the site ----------------------------------------------------------------------
SELECT cms_publish(pg_temp.post(n), NULL, NULL, false) FROM generate_series(1, 10) n WHERE n NOT IN (2);
SELECT results_eq(
  $$SELECT title, a, c FROM pg_temp.linked(1) AS t(title text, a boolean, b boolean, c boolean, d boolean) ORDER BY title$$,
  $$VALUES ('Body', false, false), ('Challenge block', true, false), ('Full address', true, false),
           ('Related', false, true), ('Section', true, false), ('Table', true, false)$$,
  'published posts link from the site, sections included');

UPDATE cms_content SET body = pg_temp.doc() WHERE id = pg_temp.post(4);
SELECT results_eq(
  $$SELECT * FROM pg_temp.linked(1) AS t(title text, a boolean, b boolean, c boolean, d boolean) WHERE title = 'Table'$$,
  $$VALUES ('Table', true, false, false, false)$$,
  'a link the draft dropped is still on the site');
UPDATE cms_content SET body = pg_temp.doc(pg_temp.para('/guides/lf-target')) WHERE id = pg_temp.post(10);
SELECT results_eq(
  $$SELECT * FROM pg_temp.linked(1) AS t(title text, a boolean, b boolean, c boolean, d boolean) WHERE title = 'Related'$$,
  $$VALUES ('Related', false, true, true, true)$$,
  'one post can show it under Related and link to it in its draft');

-- Addresses --------------------------------------------------------------------------
UPDATE cms_content SET slug = 'lf-renamed' WHERE id = pg_temp.post(1);
SELECT is(pg_temp.titles(1), 'Body, Challenge block, Full address, Related, Section, Table',
  'a new slug in the draft changes nothing until it is live');
SELECT cms_publish(pg_temp.post(1), NULL, NULL, false);
UPDATE cms_content SET body = pg_temp.doc(pg_temp.para('/guides/lf-renamed')) WHERE id = pg_temp.post(6);
SELECT is(pg_temp.titles(1), 'Body, Challenge block, Full address, Related, Section, Similar, Table',
  'links to the old address count next to links to the new one');

SELECT is(pg_temp.titles(12), 'To the draft', 'a draft is found at its own address');
UPDATE cms_content SET slug = 'lf-section' WHERE id = pg_temp.post(12);
UPDATE cms_content SET body = pg_temp.doc(pg_temp.para('/guides/lf-section')) WHERE id = pg_temp.post(13);
SELECT is(pg_temp.titles(12), '', 'a draft with the address of a live post does not get its links');
SELECT is(pg_temp.titles(3), 'To the draft', 'the live post does');

SELECT cms_unpublish(pg_temp.post(1), NULL, NULL, 'draft');
SELECT is(pg_temp.titles(1), 'Body, Challenge block, Full address, Related, Section, Similar, Table',
  'off the site, it still shows what links to it');
SELECT is(pg_temp.titles(99), '', 'a post that does not exist has no links');

-- By the id in the link ----------------------------------------------------------------
CREATE FUNCTION pg_temp.by_id(href text, n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_set(pg_temp.doc(pg_temp.para(href)), '{content,0,content,1,marks,1,attrs,postId}', to_jsonb(pg_temp.post(n)::text))
$$;
INSERT INTO cms_content (id, type, title, slug, body) VALUES
  (pg_temp.post(20), 'blog', 'By id', 'lf-by-id', pg_temp.by_id('/guides/lf-nowhere', 3)),
  (pg_temp.post(21), 'blog', 'By id elsewhere', 'lf-by-id-2', pg_temp.by_id('https://other.test/guides/lf-nowhere', 3)),
  (pg_temp.post(22), 'blog', 'Somebody else', 'lf-by-id-3', pg_temp.by_id('/guides/lf-section', 5)),
  (pg_temp.post(23), 'blog', 'Not live', 'lf-by-id-4', pg_temp.by_id('/guides/lf-section', 1));
SELECT is(pg_temp.titles(3), 'By id, Not live, To the draft',
  'an id counts whatever the address says, on this site; the id of another live post means that post, and without one the address counts');
SELECT is(pg_temp.titles(5), 'Somebody else', 'which is the one that gets it');
SELECT matches(pg_temp.titles(1), 'Not live', 'a post that is not live is found by its id as well');
SELECT results_eq($$SELECT * FROM cms_doc_links(pg_temp.by_id('/blog/a', 1))$$,
  $$VALUES ('/blog/a', 'e6760000-0000-4000-8000-000000000001')$$, 'a link is its address and its id');
SELECT results_eq($$SELECT * FROM cms_doc_links(pg_temp.doc(pg_temp.para('/blog/a')))$$,
  $$VALUES ('/blog/a', NULL::text)$$, 'or only its address');

-- Taking an address apart --------------------------------------------------------------
SELECT is(cms_href_path('/guides/a', 'site.test'), '/guides/a', 'a site link is its own path');
SELECT is(cms_href_path('http://SITE.test/guides/a/?x=1#y', 'site.test'), '/guides/a', 'query, anchor, slash and scheme are dropped');
SELECT is(cms_href_path('https://site.test.evil.test/guides/a', 'site.test'), NULL, 'a longer host is another site');
SELECT is(cms_href_path('mailto:a@site.test', 'site.test'), NULL, 'an email address has no path');

-- Who may call it ---------------------------------------------------------------------
SELECT ok(has_function_privilege('service_role', 'public.' || f, 'EXECUTE'), 'the service role can call ' || f)
FROM unnest(ARRAY['cms_linked_from(uuid, jsonb, text)']) f;
SELECT ok(NOT has_function_privilege(r, 'public.' || f, 'EXECUTE'), r || ' cannot call ' || f)
FROM unnest(ARRAY['anon', 'authenticated']) r,
  unnest(ARRAY['cms_linked_from(uuid, jsonb, text)', 'cms_doc_links(jsonb)', 'cms_href_path(text, text)']) f;

SELECT * FROM finish();
ROLLBACK;
