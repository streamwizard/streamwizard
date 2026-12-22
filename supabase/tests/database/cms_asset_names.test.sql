-- The stored file name of a CMS image. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO cms_assets (id, key, original_name, mime_type, size_bytes, status) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'cms/n/obs-settings.png', 'OBS settings.png', 'image/png', 1, 'ready');

SELECT lives_ok(
  $$ INSERT INTO cms_assets (key, mime_type, size_bytes) VALUES ('cms/n/nameless.png', 'image/png', 1) $$,
  'an image can do without a name'
);
SELECT throws_ok(
  $$ INSERT INTO cms_assets (key, original_name, mime_type, size_bytes)
     VALUES ('cms/n/long.png', repeat('a', 256), 'image/png', 1) $$,
  '23514', NULL, 'a name has a limit'
);

-- Even an author's avatar, the one image a visitor can look up, keeps its file name private.
INSERT INTO cms_authors (slug, name, avatar_asset_id) VALUES
  ('names-writer', 'Writer', 'a7000000-0000-4000-8000-000000000001');
SET LOCAL ROLE anon;
SELECT results_eq(
  $$ SELECT key FROM cms_assets WHERE key LIKE 'cms/n/%' $$,
  ARRAY['cms/n/obs-settings.png'], 'a visitor sees the avatar'
);
SELECT throws_ok($$ SELECT original_name FROM cms_assets $$, '42501', NULL, 'a visitor cannot read file names');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT original_name FROM cms_assets $$, '42501', NULL, 'nor can a signed-in user');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
