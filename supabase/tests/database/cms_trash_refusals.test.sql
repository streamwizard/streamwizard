-- A post in the trash can be read and restored, and nothing else. Run: supabase test db --local
-- cms_publish, cms_keep_both, cms_discard_changes and cms_duplicate say it in their own tests.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a6730000-0000-4000-8000-000000000001', 'sw673-alex@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_content (id, type, title, slug) VALUES ('e6730000-0000-4000-8000-000000000001', 'guide', '', 'sw673-guide');

CREATE FUNCTION pg_temp.post() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'e6730000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.alex() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'a6730000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.save(p_title text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(pg_temp.post(), pg_temp.alex(), NULL, jsonb_build_object('title', p_title, 'body_text', p_title),
    '[{"id": "f6730000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body_text": "First"}]', p_revision => 'manual');
$$;
CREATE FUNCTION pg_temp.version() RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM cms_revisions WHERE content_id = pg_temp.post() ORDER BY created_at, id LIMIT 1;
$$;
/* Everything about the post that an edit would change. */
CREATE FUNCTION pg_temp.whole() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'post', to_jsonb(c), 'draft', cms_content_snapshot(c.id),
    'versions', (SELECT count(*) FROM cms_revisions r WHERE r.content_id = c.id),
    'comments', (SELECT count(*) FROM reader_comment_posts p WHERE p.content_id = c.id)
  ) FROM cms_content c WHERE c.id = pg_temp.post();
$$;

SELECT pg_temp.save('Before');
SELECT cms_trash(pg_temp.post(), pg_temp.alex(), NULL);
CREATE TEMP TABLE trashed AS SELECT pg_temp.whole() AS v;

SELECT throws_ok($$SELECT pg_temp.save('After')$$, 'P0001', 'cms_not_found', 'a draft can''t be saved');
SELECT throws_ok(
  $$SELECT cms_save_draft(pg_temp.post(), pg_temp.alex(), NULL, '{"title": "After"}', p_expected_content_version => (SELECT content_version FROM cms_content WHERE id = pg_temp.post()))$$,
  'P0001', 'cms_not_found', 'nor by an editor that has the newest text');
SELECT throws_ok($$SELECT cms_unpublish(pg_temp.post(), pg_temp.alex(), NULL, 'archived')$$, 'P0001', 'cms_not_found', 'it can''t be archived');
SELECT throws_ok($$SELECT cms_schedule(pg_temp.post(), pg_temp.alex(), NULL, now() + interval '1 day')$$, 'P0001', 'cms_not_found', 'it can''t be scheduled');
SELECT throws_ok($$SELECT cms_unschedule(pg_temp.post(), pg_temp.alex(), NULL)$$, 'P0001', 'cms_not_found', 'and a schedule can''t be cancelled');
SELECT throws_ok(
  $$SELECT cms_restore_revision(pg_temp.post(), pg_temp.alex(), NULL, pg_temp.version())$$, 'P0001', 'cms_not_found', 'no version of it can be restored');
SELECT throws_ok($$SELECT cms_trash(pg_temp.post(), pg_temp.alex(), NULL)$$, 'P0001', 'cms_not_found', 'it goes to the trash once');
SELECT is(cms_set_review_state(pg_temp.post(), 'approved', pg_temp.alex()), false, 'its review stays as it is');
SELECT is(set_reader_comments_open(pg_temp.post(), true, pg_temp.alex()), 'gone', 'and so do the comments of readers');
SELECT is(pg_temp.whole(), (SELECT v FROM trashed), 'none of that changed anything');

-- What the admin does for Restore.
UPDATE cms_content SET deleted_at = NULL, status = 'draft' WHERE id = pg_temp.post();
SELECT lives_ok($$SELECT pg_temp.save('After')$$, 'a restored post is saved again');
SELECT is((SELECT title FROM cms_content WHERE id = pg_temp.post()), 'After', 'with the new text');
SELECT lives_ok($$SELECT cms_restore_revision(pg_temp.post(), pg_temp.alex(), NULL, pg_temp.version())$$, 'and its versions can be restored again');

SELECT * FROM finish();
ROLLBACK;
