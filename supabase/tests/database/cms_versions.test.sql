-- Which versions of a draft are kept when it is overwritten.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a6000000-0000-4000-8000-000000000001', 'sw641-sam@test.local', '{"provider":"twitch"}', '{"provider_id":"9641001001","nickname":"sw641_sam"}'),
  ('a6000000-0000-4000-8000-000000000002', 'sw641-lee@test.local', '{"provider":"twitch"}', '{"provider_id":"9641001002","nickname":"sw641_lee"}');
INSERT INTO cms_categories (id, slug, name) VALUES ('c6000000-0000-4000-8000-000000000001', 'versions', 'Versions');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e6000000-0000-4000-8000-000000000001', 'blog', '', 'nine-minutes'),
  ('e6000000-0000-4000-8000-000000000002', 'blog', '', 'two-writers'),
  ('e6000000-0000-4000-8000-000000000003', 'blog', '', 'long-session'),
  ('e6000000-0000-4000-8000-000000000004', 'blog', '', 'big-cut'),
  ('e6000000-0000-4000-8000-000000000005', 'guide', '', 'restored'),
  ('e6000000-0000-4000-8000-000000000006', 'blog', '', 'published-post');

-- save(post, writer, title, words): one save of post n, with the title standing in for the text.
CREATE FUNCTION pg_temp.save(p_post int, p_writer int, p_title text, p_words int, p_kind text DEFAULT 'autosave')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(
    ('e6000000-0000-4000-8000-00000000000' || p_post)::uuid, ('a6000000-0000-4000-8000-00000000000' || p_writer)::uuid, NULL,
    jsonb_build_object('title', p_title, 'body_text', p_title, 'word_count', p_words), p_revision => p_kind
  );
$$;
-- Lets time pass for one post: the test runs in one transaction, so its rows move back instead.
CREATE FUNCTION pg_temp.wait(p_post int, p_time interval) RETURNS void LANGUAGE sql AS $$
  UPDATE cms_revisions SET created_at = created_at - p_time WHERE content_id = ('e6000000-0000-4000-8000-00000000000' || p_post)::uuid;
  UPDATE cms_content SET created_at = created_at - p_time, draft_saved_at = draft_saved_at - p_time
    WHERE id = ('e6000000-0000-4000-8000-00000000000' || p_post)::uuid;
$$;
-- versions(post): "kind title" per version, oldest first.
CREATE FUNCTION pg_temp.versions(p_post int) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(kind || ' ' || (snapshot->>'title') ORDER BY created_at)
  FROM cms_revisions WHERE content_id = ('e6000000-0000-4000-8000-00000000000' || p_post)::uuid;
$$;
CREATE FUNCTION pg_temp.writer(p_post int, p_title text) RETURNS int LANGUAGE sql AS $$
  SELECT right(created_by::text, 1)::int FROM cms_revisions
  WHERE content_id = ('e6000000-0000-4000-8000-00000000000' || p_post)::uuid AND snapshot->>'title' = p_title;
$$;

-- 900 words in 9 minutes, then someone empties the post ------------------------
SELECT pg_temp.save(1, 1, 'D', 1);
SELECT is(pg_temp.versions(1), ARRAY['autosave D'], 'the first save starts the history');
SELECT pg_temp.wait(1, '4 minutes');
SELECT pg_temp.save(1, 1, 'Half', 400);
SELECT pg_temp.wait(1, '4 minutes');
SELECT pg_temp.save(1, 1, 'All of it', 900);
SELECT is(pg_temp.versions(1), ARRAY['autosave D'], 'steady writing keeps one version per 10 minutes');
SELECT pg_temp.wait(1, '1 minute');
SELECT pg_temp.save(1, 2, 'Oops', 0);
SELECT is(pg_temp.versions(1), ARRAY['autosave D', 'autosave All of it'], 'the 900 words are kept');
SELECT is(pg_temp.writer(1, 'All of it'), 1, 'credited to the person who wrote them');
SELECT ok(
  (SELECT created_at < now() - interval '50 seconds' FROM cms_revisions WHERE snapshot->>'title' = 'All of it'),
  'and dated when they were written'
);
SELECT is((SELECT draft_saved_by FROM cms_content WHERE slug = 'nine-minutes'), 'a6000000-0000-4000-8000-000000000002'::uuid, 'the draft is now the other person''s');

-- A change of author -----------------------------------------------------------
SELECT pg_temp.save(2, 1, 'Sam start', 100);
SELECT pg_temp.save(2, 1, 'Sam', 100);
SELECT pg_temp.save(2, 2, 'Lee', 100);
SELECT is(pg_temp.versions(2), ARRAY['autosave Sam start', 'autosave Sam'], 'what the first person left is kept');
SELECT pg_temp.save(2, 2, 'Lee more', 100);
SELECT is(cardinality(pg_temp.versions(2)), 2, 'the second person''s own next save keeps nothing extra');
SELECT pg_temp.save(2, 1, 'Sam again', 100);
SELECT is(pg_temp.versions(2), ARRAY['autosave Sam start', 'autosave Sam', 'autosave Lee more'], 'and back again');
SELECT is(pg_temp.writer(2, 'Lee more'), 2, 'each version has its own writer');

-- A long session, and a new one --------------------------------------------------
SELECT pg_temp.save(3, 1, 'v0', 100);
SELECT pg_temp.save(3, 1, 'v4', 110);
SELECT pg_temp.wait(3, '4 minutes');
SELECT pg_temp.save(3, 1, 'v8', 120);
SELECT pg_temp.wait(3, '4 minutes');
SELECT pg_temp.save(3, 1, 'v12', 130);
SELECT pg_temp.wait(3, '4 minutes');
SELECT is(pg_temp.versions(3), ARRAY['autosave v0'], 'nothing new within 10 minutes');
SELECT pg_temp.save(3, 1, 'v16', 140);
SELECT is(pg_temp.versions(3), ARRAY['autosave v0', 'autosave v12'], 'a version once the newest is over 10 minutes old');
SELECT pg_temp.save(3, 1, 'v16b', 140);
SELECT is(cardinality(pg_temp.versions(3)), 2, 'and then not for another 10 minutes');
SELECT pg_temp.wait(3, '6 minutes');
SELECT pg_temp.save(3, 1, 'Next session', 140);
SELECT is(pg_temp.versions(3), ARRAY['autosave v0', 'autosave v12', 'autosave v16b'], 'a pause of over 5 minutes keeps where it stopped');

-- A big cut by the writer --------------------------------------------------------
SELECT pg_temp.save(4, 1, 'Start', 10);
SELECT pg_temp.save(4, 1, 'Full', 50);
SELECT pg_temp.save(4, 1, 'Trimmed', 25);
SELECT is(cardinality(pg_temp.versions(4)), 1, 'half of the words gone is an edit');
SELECT pg_temp.save(4, 1, 'Full again', 50);
SELECT pg_temp.save(4, 1, 'Cut', 24);
SELECT is(pg_temp.versions(4), ARRAY['autosave Start', 'autosave Full again'], 'more than half gone keeps the text');
SELECT pg_temp.save(4, 1, 'Short', 40);
SELECT pg_temp.save(4, 1, 'Emptied', 0);
SELECT is(cardinality(pg_temp.versions(4)), 2, 'under 50 words it is just rewriting');

-- No doubles, and no moves without a change ----------------------------------------
SELECT pg_temp.save(4, 1, 'Named', 100, 'manual');
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE kind = 'manual' AND snapshot->>'title' = 'Named'), 1, 'a saved version is stored');
SELECT pg_temp.wait(4, '1 hour');
CREATE TEMP TABLE before_same AS SELECT draft_saved_at, draft_saved_by, lock_version FROM cms_content WHERE slug = 'big-cut';
SELECT pg_temp.save(4, 2, 'Named', 100);
SELECT is((SELECT draft_saved_at FROM cms_content WHERE slug = 'big-cut'), (SELECT draft_saved_at FROM before_same), 'a save that changes nothing leaves draft_saved_at');
SELECT is((SELECT draft_saved_by FROM cms_content WHERE slug = 'big-cut'), (SELECT draft_saved_by FROM before_same), 'and the writer');
SELECT is((SELECT lock_version FROM cms_content WHERE slug = 'big-cut'), (SELECT lock_version + 1 FROM before_same), 'the lock version still moves');
SELECT pg_temp.save(4, 2, 'Lee took over', 100);
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE snapshot->>'title' = 'Named'), 1, 'a state that is already the newest version is not stored twice');
SELECT cms_save_draft('e6000000-0000-4000-8000-000000000004', 'a6000000-0000-4000-8000-000000000001', NULL, '{}', p_category_ids => ARRAY['c6000000-0000-4000-8000-000000000001']::uuid[]);
SELECT is((SELECT draft_saved_by FROM cms_content WHERE slug = 'big-cut'), 'a6000000-0000-4000-8000-000000000001'::uuid, 'a changed credit counts as a change');
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE snapshot->>'title' = 'Lee took over'), 1, 'and keeps what it replaced');

-- Publishing and other moves are not writing ----------------------------------------
INSERT INTO cms_authors (id, slug, name) VALUES ('b6000000-0000-4000-8000-000000000001', 'writer', 'Writer');
INSERT INTO cms_content_authors (content_id, author_id) VALUES ('e6000000-0000-4000-8000-000000000006', 'b6000000-0000-4000-8000-000000000001');
SELECT pg_temp.save(6, 1, 'Live', 100);
SELECT pg_temp.wait(6, '1 hour');
SELECT cms_publish('e6000000-0000-4000-8000-000000000006', 'a6000000-0000-4000-8000-000000000002', NULL);
SELECT is((SELECT draft_saved_by FROM cms_content WHERE slug = 'published-post'), 'a6000000-0000-4000-8000-000000000001'::uuid, 'publishing doesn''t take over the text');
SELECT ok((SELECT draft_saved_at < now() - interval '50 minutes' FROM cms_content WHERE slug = 'published-post'), 'or move draft_saved_at');
UPDATE cms_content SET review_state = 'approved' WHERE slug = 'published-post';
SELECT pg_temp.save(6, 2, 'Next edit', 100);
SELECT is(pg_temp.versions(6), ARRAY['autosave Live', 'publish Live'], 'the published version is not stored again');
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE snapshot ?| ARRAY['draft_saved_at', 'draft_saved_by', 'review_state', 'updated_at']), 0, 'a version holds content only');

-- Restoring ------------------------------------------------------------------------
SELECT cms_save_draft('e6000000-0000-4000-8000-000000000005', 'a6000000-0000-4000-8000-000000000001', NULL,
  '{"title": "First", "word_count": 5}', '[{"id": "f6000000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body_text": "the text"}]');
SELECT cms_save_draft('e6000000-0000-4000-8000-000000000005', 'a6000000-0000-4000-8000-000000000001', NULL, '{"title": "Second"}', '[]');
CREATE TEMP TABLE first_version AS SELECT id FROM cms_revisions WHERE content_id = 'e6000000-0000-4000-8000-000000000005';
SELECT cms_restore_revision('e6000000-0000-4000-8000-000000000005', 'a6000000-0000-4000-8000-000000000002', NULL, (SELECT id FROM first_version));
SELECT is(pg_temp.versions(5), ARRAY['autosave First', 'restore Second'], 'a restore keeps what it replaces, seconds after it was written');
SELECT is(pg_temp.writer(5, 'Second'), 1, 'credited to the writer, not to who restored');
SELECT is((SELECT body_text FROM cms_guide_sections WHERE content_id = 'e6000000-0000-4000-8000-000000000005'), 'the text', 'the sections are back');
SELECT cms_restore_revision('e6000000-0000-4000-8000-000000000005', 'a6000000-0000-4000-8000-000000000002', NULL,
  (SELECT id FROM cms_revisions WHERE content_id = 'e6000000-0000-4000-8000-000000000005' AND kind = 'restore'));
SELECT is((SELECT title FROM cms_content WHERE slug = 'restored'), 'Second', 'and a restore can be undone');
SELECT is((SELECT count(*)::int FROM cms_guide_sections WHERE content_id = 'e6000000-0000-4000-8000-000000000005'), 0, 'sections included');

-- New drafts --------------------------------------------------------------------------
INSERT INTO cms_content (id, type, title, slug) VALUES ('e6000000-0000-4000-8000-000000000007', 'blog', '', 'fresh');
SELECT is((SELECT draft_saved_at FROM cms_content WHERE slug = 'fresh'), NULL, 'a post nobody saved has no save date');
SELECT pg_temp.save(7, 1, 'Template', 200, 'none');
SELECT is(pg_temp.versions(7), NULL, '''none'' stores no version');
SELECT pg_temp.wait(7, '1 day');
SELECT pg_temp.save(7, 1, 'Written', 300);
SELECT is(pg_temp.versions(7), ARRAY['autosave Template'], 'the next session keeps the template it started from');
SELECT throws_like($$SELECT pg_temp.save(7, 1, 'x', 1, 'other')$$, 'cms_invalid: unknown revision kind%', 'unknown kinds are refused');

SELECT * FROM finish();
ROLLBACK;
