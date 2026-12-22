-- Claiming image uploads that were never finished. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

-- ...0N: 1 old, 2 older, 3 fresh, 4 ready, 5 an earlier claim, 6-11 pointed at.
INSERT INTO cms_assets (id, key, mime_type, size_bytes, status, created_at) VALUES
  ('a6000000-0000-4000-8000-000000000001', 'cms/u/old.png', 'image/png', 1, 'pending', now() - interval '25 hours'),
  ('a6000000-0000-4000-8000-000000000002', 'cms/u/older.png', 'image/png', 1, 'pending', now() - interval '3 days'),
  ('a6000000-0000-4000-8000-000000000003', 'cms/u/fresh.png', 'image/png', 1, 'pending', now() - interval '23 hours'),
  ('a6000000-0000-4000-8000-000000000004', 'cms/u/ready.png', 'image/png', 1, 'ready', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000005', 'cms/u/claimed.png', 'image/png', 1, 'removing', now() - interval '2 days'),
  ('a6000000-0000-4000-8000-000000000006', 'cms/u/cover.png', 'image/png', 1, 'pending', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000007', 'cms/u/inline.png', 'image/png', 1, 'pending', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000008', 'cms/u/section.png', 'image/png', 1, 'pending', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000009', 'cms/u/live.png', 'image/png', 1, 'pending', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000010', 'cms/u/revision.png', 'image/png', 1, 'pending', now() - interval '30 days'),
  ('a6000000-0000-4000-8000-000000000011', 'cms/u/avatar.png', 'image/png', 1, 'pending', now() - interval '30 days');

INSERT INTO cms_authors (id, slug, name, avatar_asset_id) VALUES
  ('b6000000-0000-4000-8000-000000000001', 'uploads-writer', 'Writer', 'a6000000-0000-4000-8000-000000000011');
INSERT INTO cms_content (id, type, title, slug, status, cover_asset_id, body) VALUES (
  'e6000000-0000-4000-8000-000000000001', 'guide', 'Uploads', 'uploads', 'draft', 'a6000000-0000-4000-8000-000000000006',
  '{"type":"doc","content":[{"type":"image","attrs":{"assetId":"a6000000-0000-4000-8000-000000000007"}}]}'
);
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  ('e6000000-0000-4000-8000-000000000001', 'b6000000-0000-4000-8000-000000000001');
INSERT INTO cms_guide_sections (content_id, title, anchor, position, body) VALUES (
  'e6000000-0000-4000-8000-000000000001', 'One', 'one', 0,
  '{"type":"doc","content":[{"type":"image","attrs":{"assetId":"a6000000-0000-4000-8000-000000000008"}}]}'
);
INSERT INTO cms_revisions (content_id, kind, snapshot) VALUES (
  'e6000000-0000-4000-8000-000000000001', 'manual',
  '{"body":{"type":"doc","content":[{"type":"image","attrs":{"assetId":"a6000000-0000-4000-8000-000000000010"}}]}}'
);

SELECT lives_ok($$ SELECT cms_publish('e6000000-0000-4000-8000-000000000001', NULL, 0, false) $$, 'the post goes live');
UPDATE cms_content_published SET assets = '{"a6000000-0000-4000-8000-000000000009": {"key": "cms/u/live.png"}}'
  WHERE content_id = 'e6000000-0000-4000-8000-000000000001';

SELECT results_eq(
  $$ SELECT key FROM cms_claim_unfinished_uploads(interval '1 day', 1) $$,
  ARRAY['cms/u/older.png'],
  'the limit holds, oldest first'
);
SELECT results_eq(
  $$ SELECT key FROM cms_claim_unfinished_uploads(interval '1 day', 100) ORDER BY key $$,
  ARRAY['cms/u/claimed.png', 'cms/u/old.png', 'cms/u/older.png'],
  'claims what is left over a day, and earlier claims that were not finished'
);
SELECT results_eq(
  $$ SELECT key FROM cms_assets WHERE status = 'removing' ORDER BY key $$,
  ARRAY['cms/u/claimed.png', 'cms/u/old.png', 'cms/u/older.png'],
  'only those are marked'
);
SELECT is((SELECT status FROM cms_assets WHERE key = 'cms/u/fresh.png'), 'pending', 'an upload from today is left alone');
SELECT is((SELECT status FROM cms_assets WHERE key = 'cms/u/ready.png'), 'ready', 'a finished image is left alone');
SELECT is(
  (SELECT count(*)::int FROM cms_assets WHERE status = 'pending' AND created_at < now() - interval '29 days'), 6,
  'an image that a cover, text, section, live post, revision or avatar points at is left alone'
);

-- What web-admin's confirm does, after the claim.
UPDATE cms_assets SET status = 'ready' WHERE key = 'cms/u/old.png' AND status = 'pending';
SELECT is((SELECT status FROM cms_assets WHERE key = 'cms/u/old.png'), 'removing', 'a claimed upload can no longer be confirmed');

SELECT results_eq(
  $$ SELECT key FROM cms_unreferenced_assets(interval '1 day') WHERE key LIKE 'cms/u/%' $$,
  ARRAY['cms/u/ready.png'],
  'a claimed upload is not listed as an unused image'
);

DELETE FROM cms_assets WHERE status = 'removing';
SELECT is_empty($$ SELECT * FROM cms_claim_unfinished_uploads(interval '1 day', 100) $$, 'nothing left to claim');

SELECT is(has_function_privilege('anon', 'cms_claim_unfinished_uploads(interval, integer)', 'EXECUTE'), false, 'anon cannot claim');
SELECT is(has_function_privilege('authenticated', 'cms_claim_unfinished_uploads(interval, integer)', 'EXECUTE'), false, 'nor can a signed-in user');
SELECT is(has_function_privilege('authenticated', 'cms_referenced_asset_ids()', 'EXECUTE'), false, 'nor read what is in use');
SELECT is(has_function_privilege('service_role', 'cms_claim_unfinished_uploads(interval, integer)', 'EXECUTE'), true, 'the service role can claim');

SELECT * FROM finish();
ROLLBACK;
