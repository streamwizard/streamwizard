-- The fingerprint of a CMS image. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

INSERT INTO cms_assets (id, key, mime_type, size_bytes, status, fingerprint) VALUES
  ('a8000000-0000-4000-8000-000000000001', 'cms/f/a.png', 'image/png', 1, 'ready', repeat('0a', 32));
SELECT lives_ok(
  $$ INSERT INTO cms_assets (key, mime_type, size_bytes, status, fingerprint)
     VALUES ('cms/f/b.png', 'image/png', 1, 'ready', repeat('0a', 32)) $$,
  'the same file can be uploaded twice, also at the same moment'
);
SELECT lives_ok(
  $$ INSERT INTO cms_assets (key, mime_type, size_bytes) VALUES ('cms/f/c.png', 'image/png', 1) $$,
  'an image can do without a fingerprint'
);
SELECT throws_ok(
  $$ INSERT INTO cms_assets (key, mime_type, size_bytes, fingerprint) VALUES ('cms/f/d.png', 'image/png', 1, 'A1') $$,
  '23514', NULL, 'anything else than a SHA-256 is refused'
);

INSERT INTO cms_authors (slug, name, avatar_asset_id) VALUES
  ('fingerprint-writer', 'Writer', 'a8000000-0000-4000-8000-000000000001');
SET LOCAL ROLE anon;
SELECT throws_ok($$ SELECT fingerprint FROM cms_assets $$, '42501', NULL, 'a visitor cannot read it, not even of an avatar');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT fingerprint FROM cms_assets $$, '42501', NULL, 'nor can a signed-in user');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
