-- Minecraft challenges: the third content type and its challenge fields.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status, created_at) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'cms/2026/12/g/shot-1.png', 'image/png', 100, 1600, 900, 'Shot 1', 'ready', now() - interval '30 days'),
  ('a2000000-0000-4000-8000-000000000002', 'cms/2026/12/g/shot-2.png', 'image/png', 100, 1600, 900, 'Shot 2', 'ready', now() - interval '30 days');
INSERT INTO cms_authors (id, slug, name) VALUES ('b2000000-0000-4000-8000-000000000001', 'crafter', 'Crafter');

-- Constraints ---------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO cms_content (type, title, slug) VALUES ('challenge', 'No fields', 'no-fields')$$,
  '23514', NULL, 'a challenge needs its challenge fields'
);
SELECT throws_ok(
  $$INSERT INTO cms_content (type, title, slug, challenge) VALUES ('blog', 'Blog', 'blog-with-fields', '{}')$$,
  '23514', NULL, 'a blog post has no challenge fields'
);
SELECT throws_ok(
  $$INSERT INTO cms_content (type, title, slug, challenge) VALUES ('challenge', 'Array', 'array-fields', '[]')$$,
  '23514', NULL, 'challenge fields are an object'
);
SELECT throws_ok(
  $$INSERT INTO cms_content (type, title, slug) VALUES ('news', 'News', 'news')$$,
  '23514', NULL, 'unknown types are still refused'
);

INSERT INTO cms_content (id, type, title, slug, challenge) VALUES (
  'e2000000-0000-4000-8000-000000000001', 'challenge', 'Random letter blocks', 'random-letter-blocks',
  '{"release_slug":"random-letter-blocks","loader":"paper","minecraft_version":"26.4.1","links":{},"video":null,"gallery":[],"install_notes":""}'
);
INSERT INTO cms_content_authors (content_id, author_id) VALUES ('e2000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001');

-- Saving --------------------------------------------------------------------
SELECT cms_save_draft(
  'e2000000-0000-4000-8000-000000000001', NULL, 0,
  '{"challenge":{"release_slug":"random-letter-blocks","loader":"paper","minecraft_version":"26.4.1","links":{"modrinth":"https://modrinth.com/plugin/x"},"video":{"provider":"youtube","id":"dQw4w9WgXcQ"},"gallery":[{"asset_id":"a2000000-0000-4000-8000-000000000001"}],"install_notes":"One per server."}}',
  NULL, NULL, NULL, NULL, NULL, 'manual'
);
SELECT is(
  (SELECT challenge->'gallery'->0->>'asset_id' FROM cms_content WHERE id = 'e2000000-0000-4000-8000-000000000001'),
  'a2000000-0000-4000-8000-000000000001', 'save_draft writes the challenge fields'
);
SELECT is(
  (SELECT snapshot->'challenge'->>'install_notes' FROM cms_revisions WHERE content_id = 'e2000000-0000-4000-8000-000000000001' AND kind = 'manual'),
  'One per server.', 'revisions keep the challenge fields'
);
SELECT cms_save_draft('e2000000-0000-4000-8000-000000000001', NULL, 1, '{"title":"Random letter blocks!"}', NULL, NULL, NULL, NULL, NULL, 'none');
SELECT is(
  (SELECT challenge->>'loader' FROM cms_content WHERE id = 'e2000000-0000-4000-8000-000000000001'),
  'paper', 'leaving challenge out keeps it'
);
SELECT throws_ok(
  $$SELECT cms_save_draft('e2000000-0000-4000-8000-000000000001', NULL, 2, '{"challenge":null}', NULL, NULL, NULL, NULL, NULL, 'none')$$,
  '23514', NULL, 'a challenge cannot drop its fields'
);

-- Publishing ----------------------------------------------------------------
CREATE TEMP TABLE r AS SELECT cms_publish('e2000000-0000-4000-8000-000000000001', NULL, 2, false) AS v;
SELECT is((SELECT v->'after'->>'type' FROM r), 'challenge', 'footprint carries the challenge type');
SELECT is(
  (SELECT challenge->>'release_slug' FROM cms_content_published WHERE content_id = 'e2000000-0000-4000-8000-000000000001'),
  'random-letter-blocks', 'public copy has the challenge fields'
);
SELECT ok(
  (SELECT assets ? 'a2000000-0000-4000-8000-000000000001' FROM cms_content_published WHERE content_id = 'e2000000-0000-4000-8000-000000000001'),
  'gallery images resolve into assets'
);

UPDATE cms_content SET slug = 'letter-blocks' WHERE id = 'e2000000-0000-4000-8000-000000000001';
SELECT cms_publish('e2000000-0000-4000-8000-000000000001', NULL, NULL, false);
SELECT is(
  (SELECT content_id FROM cms_slug_redirects WHERE type = 'challenge' AND old_slug = 'random-letter-blocks'),
  'e2000000-0000-4000-8000-000000000001'::uuid, 'old challenge slug redirects'
);

-- Asset clean-up ------------------------------------------------------------
SELECT ok(
  NOT EXISTS (SELECT 1 FROM cms_unreferenced_assets(interval '1 day') WHERE id = 'a2000000-0000-4000-8000-000000000001'),
  'gallery images are not cleaned up'
);
SELECT ok(
  EXISTS (SELECT 1 FROM cms_unreferenced_assets(interval '1 day') WHERE id = 'a2000000-0000-4000-8000-000000000002'),
  'unused images still are'
);

SELECT * FROM finish();
ROLLBACK;
