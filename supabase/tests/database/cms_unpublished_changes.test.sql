-- draft_saved_at against the live copy's snapshot_at: what the "Unpublished changes" badge compares.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'sw643-sam@test.local', '{"provider":"twitch"}', '{"provider_id":"9643001001","nickname":"sw643_sam"}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b7000000-0000-4000-8000-000000000001', 'writer', 'Writer');
INSERT INTO cms_categories (id, slug, name) VALUES ('c7000000-0000-4000-8000-000000000001', 'badges', 'Badges');
INSERT INTO cms_content (id, type, title, slug) VALUES ('e7000000-0000-4000-8000-000000000001', 'blog', '', 'badge');
INSERT INTO cms_content_authors (content_id, author_id) VALUES ('e7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001');

CREATE FUNCTION pg_temp.save(p_fields jsonb, p_categories uuid[] DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft('e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', NULL, p_fields, p_category_ids => p_categories);
$$;
CREATE FUNCTION pg_temp.unpublished() RETURNS boolean LANGUAGE sql AS $$
  SELECT c.draft_saved_at > p.snapshot_at
  FROM cms_content c JOIN cms_content_published p ON p.content_id = c.id
  WHERE c.id = 'e7000000-0000-4000-8000-000000000001';
$$;
-- The test runs in one transaction, so a publish that comes after a save has to move the save back instead.
CREATE FUNCTION pg_temp.publish() RETURNS jsonb LANGUAGE sql AS $$
  UPDATE cms_content SET draft_saved_at = now() - interval '1 minute' WHERE id = 'e7000000-0000-4000-8000-000000000001';
  SELECT cms_publish('e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', NULL);
$$;

SELECT pg_temp.save('{"title": "Live"}');
SELECT pg_temp.publish();
SELECT is(pg_temp.unpublished(), false, 'nothing is unpublished right after publishing');

UPDATE cms_content SET review_state = 'approved', reviewed_at = now() WHERE slug = 'badge';
SELECT is(pg_temp.unpublished(), false, 'a review is not an edit');

SELECT pg_temp.save('{"noindex": true}');
SELECT is(pg_temp.unpublished(), true, 'a changed setting is');

SELECT pg_temp.publish();
SELECT pg_temp.save('{"title": "Live", "noindex": true}');
SELECT is(pg_temp.unpublished(), false, 'saving the same content again is not');

SELECT pg_temp.save('{}', ARRAY['c7000000-0000-4000-8000-000000000001']::uuid[]);
SELECT is(pg_temp.unpublished(), true, 'a changed category is');

SELECT * FROM finish();
ROLLBACK;
