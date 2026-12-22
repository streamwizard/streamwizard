-- Restoring the copy a browser kept can always be undone from Revisions.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a8000000-0000-4000-8000-000000000001', 'sw642-sam@test.local', '{"provider":"twitch"}', '{"provider_id":"9642001001","nickname":"sw642_sam"}');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e8000000-0000-4000-8000-000000000001', 'blog', '', 'restored-copy');

-- One writer with two computers, all within a few minutes.
CREATE FUNCTION pg_temp.save(p_title text, p_kind text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(
    'e8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001', NULL,
    jsonb_build_object('title', p_title, 'word_count', 100), p_revision => p_kind
  );
$$;
CREATE FUNCTION pg_temp.versions() RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(kind || ' ' || (snapshot->>'title') ORDER BY created_at)
  FROM cms_revisions WHERE content_id = 'e8000000-0000-4000-8000-000000000001';
$$;

SELECT pg_temp.save('Start', 'autosave');
SELECT pg_temp.save('Laptop', 'autosave');
SELECT pg_temp.save('Desktop', 'autosave');
SELECT is(pg_temp.versions(), ARRAY['autosave Start'], 'a plain save by the same writer keeps nothing extra');

SELECT pg_temp.save('Old copy', 'restore');
SELECT is(pg_temp.versions(), ARRAY['autosave Start', 'restore Desktop'], 'a restored copy keeps the version it replaces');
SELECT is((SELECT title FROM cms_content WHERE slug = 'restored-copy'), 'Old copy', 'and is the draft now');
SELECT pg_temp.save('Old copy, edited', 'autosave');
SELECT is(cardinality(pg_temp.versions()), 2, 'editing on afterwards keeps nothing extra');

SELECT cms_restore_revision(
  'e8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001', NULL,
  (SELECT id FROM cms_revisions WHERE snapshot->>'title' = 'Desktop')
);
SELECT is((SELECT title FROM cms_content WHERE slug = 'restored-copy'), 'Desktop', 'the replaced version comes back');
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE snapshot->>'title' = 'Old copy, edited'), 1, 'and the restored copy is kept too');

SELECT * FROM finish();
ROLLBACK;
