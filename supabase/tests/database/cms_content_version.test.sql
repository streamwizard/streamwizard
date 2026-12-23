-- content_version, and which save counts as the editor's own.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(61);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a9000000-0000-4000-8000-000000000001', 'sw672-alex@test.local', '{"provider":"email"}', '{}'),
  ('a9000000-0000-4000-8000-000000000002', 'sw672-sam@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES
  ('b9000000-0000-4000-8000-000000000001', 'v-one', 'One'), ('b9000000-0000-4000-8000-000000000002', 'v-two', 'Two');
INSERT INTO cms_categories (id, slug, name) VALUES ('c9000000-0000-4000-8000-000000000001', 'v-obs', 'OBS');
INSERT INTO cms_tags (id, slug, name) VALUES ('d9000000-0000-4000-8000-000000000001', 'v-alerts', 'Alerts');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  ('fa000000-0000-4000-8000-000000000001', 'cms/pgtap/version.png', 'image/png', 100, 16, 9, 'x', 'ready');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e9000000-0000-4000-8000-000000000001', 'guide', 'Draft', 'v-guide'),
  ('e9000000-0000-4000-8000-000000000002', 'blog', 'Related', 'v-related'),
  ('e9000000-0000-4000-8000-000000000003', 'blog', 'Two editors', 'v-editors');

CREATE FUNCTION pg_temp.v(p_id uuid DEFAULT 'e9000000-0000-4000-8000-000000000001') RETURNS integer LANGUAGE sql AS $$
  SELECT content_version FROM cms_content WHERE id = p_id;
$$;

-- Everything the draft holds ---------------------------------------------------
-- Each row changes one thing: the version goes up by one, and saving the same again leaves it.
CREATE TEMP TABLE parts (n serial, name text, fields jsonb, sections jsonb, authors uuid[], categories uuid[], tags uuid[], related uuid[]);
INSERT INTO parts (name, fields) VALUES
  ('title', '{"title": "Changed"}'), ('slug', '{"slug": "v-changed"}'), ('excerpt', '{"excerpt": "x"}'),
  ('summary', '{"summary": "x"}'), ('body', '{"body": {"type": "doc", "content": [{"type": "paragraph"}]}}'),
  ('cover', '{"cover_asset_id": "fa000000-0000-4000-8000-000000000001"}'),
  ('social image', '{"og_asset_id": "fa000000-0000-4000-8000-000000000001"}'),
  ('seo title', '{"seo_title": "x"}'), ('seo description', '{"seo_description": "x"}'),
  ('canonical url', '{"canonical_url": "https://example.com"}'), ('noindex', '{"noindex": true}'),
  ('featured', '{"is_featured": true}'), ('pin', '{"pinned_rank": 3}'), ('comments switch', '{"comments_enabled": false}'),
  ('difficulty', '{"difficulty": "beginner"}'), ('minutes', '{"estimated_minutes": 5}'), ('prerequisites', '{"prerequisites": ["OBS"]}');
INSERT INTO parts (name, sections) VALUES
  ('new sections', '[{"id": "f9000000-0000-4000-8000-000000000001", "title": "A", "anchor": "a"}, {"id": "f9000000-0000-4000-8000-000000000002", "title": "B", "anchor": "b"}]'),
  ('a section title', '[{"id": "f9000000-0000-4000-8000-000000000001", "title": "A2", "anchor": "a"}, {"id": "f9000000-0000-4000-8000-000000000002", "title": "B", "anchor": "b"}]'),
  ('a section text', '[{"id": "f9000000-0000-4000-8000-000000000001", "title": "A2", "anchor": "a", "body": {"type": "doc", "content": [{"type": "paragraph"}]}}, {"id": "f9000000-0000-4000-8000-000000000002", "title": "B", "anchor": "b"}]'),
  ('section order', '[{"id": "f9000000-0000-4000-8000-000000000002", "title": "B", "anchor": "b"}, {"id": "f9000000-0000-4000-8000-000000000001", "title": "A2", "anchor": "a", "body": {"type": "doc", "content": [{"type": "paragraph"}]}}]'),
  ('a removed section', '[{"id": "f9000000-0000-4000-8000-000000000002", "title": "B", "anchor": "b"}]');
INSERT INTO parts (name, authors) VALUES
  ('authors', '{b9000000-0000-4000-8000-000000000001,b9000000-0000-4000-8000-000000000002}'),
  ('author order', '{b9000000-0000-4000-8000-000000000002,b9000000-0000-4000-8000-000000000001}');
INSERT INTO parts (name, categories) VALUES ('categories', '{c9000000-0000-4000-8000-000000000001}');
INSERT INTO parts (name, fields) VALUES ('main category', '{"primary_category_id": "c9000000-0000-4000-8000-000000000001"}');
INSERT INTO parts (name, tags) VALUES ('tags', '{d9000000-0000-4000-8000-000000000001}'), ('no tags', '{}');
INSERT INTO parts (name, related) VALUES ('related posts', '{e9000000-0000-4000-8000-000000000002}');

CREATE FUNCTION pg_temp.save_part(p parts) RETURNS integer LANGUAGE sql AS $$
  SELECT (cms_save_draft(
    'e9000000-0000-4000-8000-000000000001', NULL, NULL, coalesce(p.fields, '{}'), p.sections, p.authors, p.categories, p.tags, p.related
  )->>'content_version')::integer;
$$;
CREATE TEMP TABLE part_results AS SELECT name, 0 AS up, 0 AS again FROM parts WHERE false;
DO $$
DECLARE p parts; v_before integer; v_first integer; v_second integer;
BEGIN
  FOR p IN SELECT * FROM parts ORDER BY n LOOP
    v_before := pg_temp.v();
    v_first := pg_temp.save_part(p);
    v_second := pg_temp.save_part(p);
    INSERT INTO part_results VALUES (p.name, v_first - v_before, v_second - v_first);
  END LOOP;
END $$;
SELECT is((SELECT up FROM part_results r WHERE r.name = p.name), 1, p.name || ': a change is a new version') FROM parts p ORDER BY n;
SELECT is((SELECT array_agg(name) FROM part_results WHERE again <> 0), NULL, 'saving the same again never is');
SELECT is(pg_temp.v(), (SELECT count(*)::integer FROM parts), 'the save returns the version that is stored');

SELECT cms_restore_revision(
  'e9000000-0000-4000-8000-000000000001', NULL, NULL,
  (SELECT id FROM cms_revisions WHERE content_id = 'e9000000-0000-4000-8000-000000000001' ORDER BY created_at LIMIT 1)
);
SELECT is(pg_temp.v(), (SELECT count(*)::integer + 1 FROM parts), 'a restored version is a new one');

-- Everything that isn't text ----------------------------------------------------
CREATE TEMP TABLE before_moves AS SELECT pg_temp.v() AS v, lock_version FROM cms_content WHERE id = 'e9000000-0000-4000-8000-000000000001';
CREATE FUNCTION pg_temp.moved() RETURNS integer LANGUAGE sql AS $$ SELECT pg_temp.v() - v FROM before_moves $$;
SELECT cms_save_draft('e9000000-0000-4000-8000-000000000001', NULL, NULL, '{"title": "Ready", "canonical_url": null}', NULL, '{b9000000-0000-4000-8000-000000000001}');
UPDATE before_moves SET v = pg_temp.v();

SELECT cms_set_review_state('e9000000-0000-4000-8000-000000000001', 'approved', 'a9000000-0000-4000-8000-000000000002');
SELECT is(pg_temp.moved(), 0, 'a review leaves it');
SELECT cms_schedule('e9000000-0000-4000-8000-000000000001', NULL, NULL, now() + interval '1 hour');
SELECT is(pg_temp.moved(), 0, 'scheduling leaves it');
SELECT cms_unschedule('e9000000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.moved(), 0, 'cancelling the schedule leaves it');
SELECT cms_publish('e9000000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.moved(), 0, 'publishing leaves it');
SELECT cms_unpublish('e9000000-0000-4000-8000-000000000001', NULL, NULL, 'draft');
SELECT is(pg_temp.moved(), 0, 'unpublishing leaves it');
-- The scheduler's two steps in one go, as when the checks rest-api runs in
-- between pass.
CREATE FUNCTION pg_temp.run_scheduler(p_limit integer DEFAULT 20)
RETURNS TABLE (content_id uuid, scheduled_by uuid, ok boolean, result jsonb, error text, detail text, retry_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  due record;
BEGIN
  FOR due IN SELECT d.content_id AS id, d.lock_version AS version FROM public.cms_due_scheduled(p_limit) d LOOP
    RETURN QUERY SELECT * FROM public.cms_finish_scheduled(due.id, due.version, 'passed');
  END LOOP;
END;
$$;

SELECT cms_schedule('e9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000001', NULL, now() + interval '1 hour');
UPDATE cms_content SET publish_at = now() - interval '1 minute' WHERE id = 'e9000000-0000-4000-8000-000000000001';
SELECT is((SELECT ok FROM pg_temp.run_scheduler()), true, 'the scheduler publishes it');
SELECT is(pg_temp.moved(), 0, 'and leaves it');
SELECT cms_trash('e9000000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.moved(), 0, 'the trash leaves it');
UPDATE cms_content SET deleted_at = NULL WHERE id = 'e9000000-0000-4000-8000-000000000001';
SELECT ok((SELECT c.lock_version > b.lock_version + 6 FROM cms_content c, before_moves b WHERE c.id = 'e9000000-0000-4000-8000-000000000001'), 'lock_version went up for each of them');

-- Versions of the text ----------------------------------------------------------
SELECT ok(
  NOT cms_content_snapshot('e9000000-0000-4000-8000-000000000001') ?| ARRAY['content_version', 'last_save_editor', 'last_save_number'],
  'a version of the text doesn''t hold the new columns'
);
SELECT is(
  (SELECT count(*)::integer FROM cms_revisions WHERE snapshot ?| ARRAY['content_version', 'last_save_editor', 'last_save_number']),
  0, 'and neither does a stored one'
);

SELECT cms_duplicate('e9000000-0000-4000-8000-000000000001', NULL, 'Copy', 'v-copy');
SELECT results_eq(
  $$SELECT content_version, last_save_editor, last_save_number FROM cms_content WHERE slug = 'v-copy'$$,
  $$VALUES (0, NULL::uuid, NULL::integer)$$, 'a duplicate starts with its own'
);

-- Two open editors ---------------------------------------------------------------
-- Alex's tab is editor 1, Sam's is editor 2. Each says which version its text was written on.
CREATE FUNCTION pg_temp.save(p_editor integer, p_number integer, p_on integer, p_title text, p_kind text DEFAULT 'autosave')
RETURNS integer LANGUAGE sql AS $$
  SELECT (cms_save_draft(
    'e9000000-0000-4000-8000-000000000003', ('a9000000-0000-4000-8000-00000000000' || p_editor)::uuid, NULL,
    jsonb_build_object('title', p_title), p_revision => p_kind, p_expected_content_version => p_on,
    p_editor_id => ('99000000-0000-4000-8000-00000000000' || p_editor)::uuid, p_save_number => p_number
  )->>'content_version')::integer;
$$;
CREATE FUNCTION pg_temp.title() RETURNS text LANGUAGE sql AS $$
  SELECT title FROM cms_content WHERE id = 'e9000000-0000-4000-8000-000000000003';
$$;

SELECT is(pg_temp.save(1, 1, 0, 'one'), 1, 'a save on the version it was written on');
SELECT is(pg_temp.save(1, 2, 0, 'one two'), 2, 'a next save goes on from its own, also when that one was never answered');
SELECT is(pg_temp.save(1, 3, 0, 'one two'), 2, 'a second try of the same text is saved, and no new version');
SELECT is(pg_temp.title(), 'one two', 'the newest text is there');

SELECT throws_ok($$SELECT pg_temp.save(1, 1, 0, 'one')$$, 'P0001', 'cms_conflict', 'a save that arrives after a newer one is refused');
SELECT throws_ok($$SELECT pg_temp.save(1, 2, 2, 'one two late')$$, 'P0001', 'cms_conflict', 'also when it was written on the version that is there');
SELECT throws_ok($$SELECT pg_temp.save(1, 3, 2, 'one two late')$$, 'P0001', 'cms_conflict', 'and a number only counts once');
SELECT is(pg_temp.title(), 'one two', 'the newest text stays');

SELECT throws_ok($$SELECT pg_temp.save(2, 1, 1, 'Sam')$$, 'P0001', 'cms_conflict', 'someone else''s save on an old version is a conflict');
SELECT is(pg_temp.save(2, 2, 2, 'Sam'), 3, 'and on this version it saves');
SELECT throws_ok($$SELECT pg_temp.save(1, 4, 2, 'one two three')$$, 'P0001', 'cms_conflict', 'after that the first editor has a conflict');

SELECT pg_temp.save(1, 5, 3, 'Both');
SELECT pg_temp.save(2, 3, 4, 'Both');
SELECT throws_ok($$SELECT pg_temp.save(1, 6, 3, 'Alex')$$, 'P0001', 'cms_conflict', 'someone else saving the same text counts as a save after yours');
SELECT is(pg_temp.save(1, 7, 4, 'Alex'), 5, 'but it isn''t a new version, so who knows this one saves on');

SELECT cms_save_draft('e9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-000000000002', NULL, '{"title": "Old tab"}');
SELECT throws_ok($$SELECT pg_temp.save(1, 8, 5, 'Alex')$$, 'P0001', 'cms_conflict', 'a save without a number counts as someone else''s');

UPDATE cms_content SET lock_version = lock_version + 1 WHERE id = 'e9000000-0000-4000-8000-000000000003';
SELECT is(pg_temp.save(1, 9, 6, 'After a publish'), 7, 'a post that was only moved is no conflict');
SELECT throws_ok(
  $$SELECT cms_save_draft('e9000000-0000-4000-8000-000000000003', NULL, 3, '{"title": "Old app"}')$$,
  'P0001', 'cms_conflict', 'a call with the old arguments is still checked on lock_version'
);
SELECT throws_like(
  $$SELECT cms_save_draft('e9000000-0000-4000-8000-000000000003', NULL, NULL, '{}', p_save_number => 1)$$,
  'cms_invalid: a numbered save needs both%', 'a number without an editor is refused'
);

SELECT * FROM finish();
ROLLBACK;
