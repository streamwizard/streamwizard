-- Replacing the file of an image. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(33);

CREATE FUNCTION pg_temp.image(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a9000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.post(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e9000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.doc(n int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'image',
    'attrs', jsonb_build_object('assetId', pg_temp.image(n), 'alt', 'In the text', 'size', 50))));
$$;
CREATE FUNCTION pg_temp.live_file(p int, n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', a->>'key', a->>'width', a->>'height', a->>'mime_type', a->>'alt')
  FROM (SELECT assets->(pg_temp.image(n)::text) AS a FROM public.cms_content_published WHERE content_id = pg_temp.post(p)) x;
$$;
CREATE FUNCTION pg_temp.to_delete() RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY(SELECT key FROM public.cms_replaced_files_to_delete('30 days', 100) ORDER BY key);
$$;

-- 1: the image. 2: another one. 11 to 14: uploads that aren't confirmed, 13 is being cleaned up.
INSERT INTO cms_assets (id, key, original_name, mime_type, size_bytes, width, height, alt, status, fingerprint) VALUES
  (pg_temp.image(1), 'cms/r/old.png', 'old.png', 'image/png', 10, 400, 300, 'The settings', 'ready', repeat('1', 64)),
  (pg_temp.image(2), 'cms/r/other.png', 'other.png', 'image/png', 10, 40, 30, 'Other', 'ready', NULL),
  (pg_temp.image(11), 'cms/r/new.webp', 'new.webp', 'image/webp', 20, 800, 200, '', 'pending', repeat('2', 64)),
  (pg_temp.image(12), 'cms/r/newer.png', 'newer.png', 'image/png', 30, 10, 20, '', 'pending', NULL),
  (pg_temp.image(13), 'cms/r/last.png', 'last.png', 'image/png', 30, 10, 20, '', 'removing', NULL),
  (pg_temp.image(14), 'cms/r/third.png', 'third.png', 'image/png', 30, 11, 22, '', 'pending', NULL);
INSERT INTO cms_authors (id, slug, name, avatar_asset_id) VALUES
  ('b9000000-0000-4000-8000-000000000001', 'replace-writer', 'Writer', pg_temp.image(1));
INSERT INTO cms_content (id, type, title, slug, cover_asset_id, body) VALUES
  (pg_temp.post(1), 'blog', 'Cover', 'replace-cover', pg_temp.image(1), pg_temp.doc(2)),
  (pg_temp.post(2), 'blog', 'Text', 'replace-text', NULL, pg_temp.doc(1)),
  (pg_temp.post(3), 'blog', 'Without', 'replace-without', NULL, pg_temp.doc(2));
INSERT INTO cms_content_authors (content_id, author_id)
SELECT pg_temp.post(n), 'b9000000-0000-4000-8000-000000000001' FROM generate_series(1, 3) n;
SELECT cms_publish(pg_temp.post(n), NULL, 0, false) FROM generate_series(1, 3) n;
UPDATE cms_assets SET alt = 'Changed after publishing' WHERE id = pg_temp.image(1);
UPDATE cms_content SET review_state = 'requested' WHERE id = pg_temp.post(1);
DELETE FROM cms_revalidate_queue;

CREATE TEMP TABLE before AS
  SELECT c.id, to_jsonb(c) AS post, to_jsonb(p) - 'assets' AS live
  FROM cms_content c JOIN cms_content_published p ON p.content_id = c.id;
CREATE TEMP TABLE r (step text, v jsonb);

INSERT INTO r SELECT 'first', cms_replace_asset(pg_temp.image(1), pg_temp.image(11));

SELECT is(
  (SELECT row(key, original_name, mime_type, size_bytes, width, height, fingerprint, status)::text FROM cms_assets WHERE id = pg_temp.image(1)),
  '(cms/r/new.webp,new.webp,image/webp,20,800,200,' || repeat('2', 64) || ',ready)', 'the image has the new file');
SELECT is((SELECT alt FROM cms_assets WHERE id = pg_temp.image(1)), 'Changed after publishing', 'and its own alt text');
SELECT is((SELECT count(*)::int FROM cms_assets WHERE id = pg_temp.image(11)), 0, 'the upload is no image of its own');
SELECT is(pg_temp.live_file(1, 1), 'cms/r/new.webp 800 200 image/webp The settings', 'a live cover has it, with the alt text it was published with');
SELECT is(pg_temp.live_file(2, 1), 'cms/r/new.webp 800 200 image/webp The settings', 'so has a live text');
SELECT is(pg_temp.live_file(1, 2), 'cms/r/other.png 40 30 image/png Other', 'another image in the same post stays');
SELECT results_eq(
  $$ SELECT c.id, to_jsonb(c), to_jsonb(p) - 'assets' FROM cms_content c JOIN cms_content_published p ON p.content_id = c.id ORDER BY 1 $$,
  $$ SELECT id, post, live FROM before ORDER BY 1 $$,
  'nothing else moves: no lock_version, so no conflict, no date and no review state');

-- The refresh.
SELECT is(
  (SELECT array_agg(x->'footprint'->>'slug') FROM r, LATERAL jsonb_array_elements(v) x WHERE step = 'first'),
  ARRAY['replace-cover', 'replace-text'], 'the live posts with the image come back');
SELECT results_eq(
  $$ SELECT (x->>'refresh_id')::bigint, x->'footprint', x->'footprint' FROM r, LATERAL jsonb_array_elements(v) x WHERE step = 'first' ORDER BY 1 $$,
  $$ SELECT id, before, after FROM cms_revalidate_queue ORDER BY 1 $$,
  'each with the refresh that is queued for it');

-- The same upload once more: a lost answer, or a second click.
INSERT INTO r SELECT 'again', cms_replace_asset(pg_temp.image(1), pg_temp.image(11));
SELECT is((SELECT key FROM cms_assets WHERE id = pg_temp.image(1)), 'cms/r/new.webp', 'a second time changes nothing');
SELECT is((SELECT array_agg(key) FROM cms_replaced_files), ARRAY['cms/r/old.png'], 'and the new file is not taken for an old one');
SELECT is((SELECT jsonb_array_length(v) FROM r WHERE step = 'again'), 2, 'but refreshes the pages again');

-- What can't be done.
SELECT throws_ok($$ SELECT cms_replace_asset(pg_temp.image(2), pg_temp.image(11)) $$, 'cms_not_found', 'an upload replaces one image');
SELECT throws_ok($$ SELECT cms_replace_asset(pg_temp.image(2), pg_temp.image(13)) $$, 'cms_not_found', 'an upload that is being cleaned up is too late');
SELECT throws_ok($$ SELECT cms_replace_asset(pg_temp.image(2), pg_temp.image(1)) $$, 'cms_not_found', 'an image is no upload');
SELECT throws_ok($$ SELECT cms_replace_asset(pg_temp.image(2), pg_temp.image(2)) $$, 'cms_not_found', 'nor can it replace itself');
SELECT throws_ok($$ SELECT cms_replace_asset(pg_temp.image(20), pg_temp.image(12)) $$, 'cms_not_found', 'an image that is gone has no file');
SELECT is((SELECT status FROM cms_assets WHERE id = pg_temp.image(12)), 'pending', 'and the upload is still there');
SELECT is(pg_temp.live_file(3, 2), 'cms/r/other.png 40 30 image/png Other', 'the image keeps its file');

-- Publishing: from the new file, also when the publish read the old one.
SELECT lives_ok($$ SELECT cms_publish(pg_temp.post(1), NULL, NULL, false) $$, 'an open post can still be published');
SELECT is(pg_temp.live_file(1, 1), 'cms/r/new.webp 800 200 image/webp Changed after publishing', 'with the new file');
UPDATE cms_content_published SET assets = jsonb_set(assets, ARRAY[pg_temp.image(1)::text, 'key'], '"cms/r/old.png"')
WHERE content_id = pg_temp.post(1);
SELECT is(pg_temp.live_file(1, 1), 'cms/r/new.webp 800 200 image/webp Changed after publishing', 'the old file cannot come back');

-- A version from before.
SELECT lives_ok(
  $$ SELECT cms_restore_revision(pg_temp.post(1), NULL, NULL, (SELECT min(id::text)::uuid FROM cms_revisions WHERE content_id = pg_temp.post(1))) $$,
  'an old version can be restored');
SELECT is((SELECT cover_asset_id FROM cms_content WHERE id = pg_temp.post(1)), pg_temp.image(1), 'and has the image');

-- The old file.
SELECT is(pg_temp.to_delete(), '{}'::text[], 'an old file stays for a while');
UPDATE cms_replaced_files SET replaced_at = now() - interval '29 days';
SELECT is(pg_temp.to_delete(), '{}'::text[], 'for the whole period');
UPDATE cms_replaced_files SET replaced_at = now() - interval '31 days';
SELECT is(pg_temp.to_delete(), ARRAY['cms/r/old.png'], 'and can go after it');
SELECT is(
  (SELECT count(*)::int FROM cms_claim_unfinished_uploads('-1 day', 100) WHERE key IN ('cms/r/old.png', 'cms/r/new.webp')), 0,
  'cleaning up unfinished uploads takes neither file');
INSERT INTO cms_assets (key, mime_type, size_bytes, status) VALUES ('cms/r/old.png', 'image/png', 1, 'ready');
SELECT is(pg_temp.to_delete(), '{}'::text[], 'a file that is in use never goes');
DELETE FROM cms_assets WHERE key = 'cms/r/old.png';

-- Twice in a row: both old files are kept, and both go.
-- Claimed by the clean-up above.
UPDATE cms_assets SET status = 'pending' WHERE id = pg_temp.image(14);
SELECT cms_replace_asset(pg_temp.image(1), pg_temp.image(14));
UPDATE cms_replaced_files SET replaced_at = now() - interval '31 days';
SELECT is(pg_temp.to_delete(), ARRAY['cms/r/new.webp', 'cms/r/old.png'], 'every earlier file is remembered');

SELECT is(has_function_privilege('authenticated', 'cms_replace_asset(uuid, uuid)', 'EXECUTE'), false, 'signed-in users cannot replace');
SELECT is(has_function_privilege('anon', 'cms_replaced_files_to_delete(interval, integer)', 'EXECUTE'), false, 'nor visitors ask');
SELECT is(has_table_privilege('authenticated', 'cms_replaced_files', 'SELECT'), false, 'and the list is private');

SELECT * FROM finish();
ROLLBACK;
