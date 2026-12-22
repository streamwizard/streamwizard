-- "Used in" of the media library: every kind of place, and the same answer as
-- the check that decides what may be deleted. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(30);

CREATE FUNCTION pg_temp.image(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a6820000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.post(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e6820000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.doc(VARIADIC images int[] DEFAULT '{}') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', coalesce(jsonb_agg(
    jsonb_build_object('type', 'image', 'attrs', jsonb_build_object('assetId', pg_temp.image(n)))), '[]'))
  FROM unnest(images) n;
$$;
-- "Title: places | sections | versions", a line per post or author.
CREATE FUNCTION pg_temp.used_in(n int) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(
    concat(u.type, ' ', u.title, CASE WHEN u.deleted THEN ' (deleted)' END, ': ', array_to_string(u.places, ', '),
      ' | ' || nullif(array_to_string(u.sections, ', '), ''), ' | ' || nullif(u.versions, 0)),
    E'\n' ORDER BY u.title), 'nowhere')
  FROM public.cms_asset_usage(ARRAY[pg_temp.image(n)]) u;
$$;
CREATE FUNCTION pg_temp.refused(n int) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.cms_delete_asset_from_versions(pg_temp.image(n));
  RETURN false;
EXCEPTION WHEN raise_exception THEN
  RETURN SQLERRM = 'cms_invalid: this image is still used';
END;
$$;
-- The images the library calls used, against the ones the clean-up does.
CREATE FUNCTION pg_temp.agrees(p_when text) RETURNS text LANGUAGE sql AS $$
  SELECT set_eq(
    $q$ SELECT DISTINCT u.asset_id FROM public.cms_asset_usage(ARRAY(SELECT id FROM public.cms_assets)) u $q$,
    $q$ SELECT id FROM public.cms_assets EXCEPT SELECT id FROM public.cms_unreferenced_assets(interval '-1 day') $q$,
    p_when);
$$;

-- Every image counts, the ones from the seed too.
UPDATE cms_assets SET status = 'ready';
INSERT INTO cms_assets (id, key, mime_type, size_bytes, status)
SELECT pg_temp.image(n), 'cms/used-in/' || n || '.png', 'image/png', 1, 'ready' FROM generate_series(1, 20) n;

INSERT INTO cms_authors (id, slug, name, avatar_asset_id, deleted_at) VALUES
  ('b6820000-0000-4000-8000-000000000001', 'used-in-writer', 'Writer', pg_temp.image(1), NULL),
  ('b6820000-0000-4000-8000-000000000002', 'used-in-gone', 'Gone', pg_temp.image(2), now());
INSERT INTO cms_content (id, type, title, slug, cover_asset_id, og_asset_id, body, deleted_at) VALUES
  (pg_temp.post(1), 'guide', 'Guide', 'used-in-guide', pg_temp.image(3), pg_temp.image(4), pg_temp.doc(5, 6), NULL),
  (pg_temp.post(2), 'blog', 'Trashed', 'used-in-trash', NULL, NULL, pg_temp.doc(8), now()),
  (pg_temp.post(3), 'blog', 'Blog', 'used-in-blog', pg_temp.image(6), pg_temp.image(6), pg_temp.doc(6, 6), NULL),
  (pg_temp.post(4), 'guide', 'Old guide', 'used-in-old-guide', NULL, NULL, pg_temp.doc(), NULL);
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  (pg_temp.post(1), 'b6820000-0000-4000-8000-000000000001');
INSERT INTO cms_guide_sections (id, content_id, title, anchor, position, body) VALUES
  ('d6820000-0000-4000-8000-000000000001', pg_temp.post(1), 'Sound', 'sound', 1, pg_temp.doc(7)),
  ('d6820000-0000-4000-8000-000000000002', pg_temp.post(1), 'Picture', 'picture', 0, pg_temp.doc(7));
INSERT INTO cms_revisions (content_id, kind, snapshot) VALUES
  (pg_temp.post(3), 'manual', jsonb_build_object('cover_asset_id', pg_temp.image(9), 'og_asset_id', pg_temp.image(10),
    'body', pg_temp.doc(11))),
  (pg_temp.post(3), 'manual', jsonb_build_object('body', pg_temp.doc(11, 6))),
  (pg_temp.post(4), 'manual', jsonb_build_object('sections', jsonb_build_array(jsonb_build_object('body', pg_temp.doc(12)))));

SELECT is(pg_temp.used_in(1), 'author Writer: avatar', 'an avatar');
SELECT is(pg_temp.used_in(2), 'author Gone (deleted): avatar', 'the avatar of a deleted author');
SELECT is(pg_temp.used_in(3), 'guide Guide: cover', 'a cover');
SELECT is(pg_temp.used_in(4), 'guide Guide: share_image', 'a share image');
SELECT is(pg_temp.used_in(5), 'guide Guide: text', 'a text');
SELECT is(pg_temp.used_in(7), 'guide Guide: section | Picture, Sound', 'guide sections, by name and in their order');
SELECT is(pg_temp.used_in(8), 'blog Trashed (deleted): text', 'a post in the trash');
SELECT is(pg_temp.used_in(9), 'blog Blog: version | 1', 'the cover of an old version');
SELECT is(pg_temp.used_in(10), 'blog Blog: version | 1', 'the share image of an old version');
SELECT is(pg_temp.used_in(11), 'blog Blog: version | 2', 'the text of old versions, and how many');
SELECT is(pg_temp.used_in(12), 'guide Old guide: version | 1', 'a section of an old version');
SELECT is(
  pg_temp.used_in(6), E'blog Blog: cover, share_image, text, version | 1\nguide Guide: text',
  'one row per post, however often the image is in it'
);
SELECT is(pg_temp.used_in(20), 'nowhere', 'an image nothing uses');
SELECT pg_temp.agrees('drafts, sections, authors and versions: the clean-up agrees');

-- Live: the draft moves on, the site still shows what was published.
SELECT lives_ok($$ SELECT cms_publish(pg_temp.post(1), NULL, 0, false) $$, 'the guide goes live');
DELETE FROM cms_revisions WHERE content_id = pg_temp.post(1);
UPDATE cms_content SET cover_asset_id = NULL, og_asset_id = NULL, body = pg_temp.doc() WHERE id = pg_temp.post(1);
DELETE FROM cms_guide_sections WHERE id = 'd6820000-0000-4000-8000-000000000001';
SELECT is(
  ARRAY(SELECT pg_temp.used_in(n) FROM unnest(ARRAY[3, 4, 5]) n),
  array_fill('guide Guide: live'::text, ARRAY[3]),
  'a cover, share image and text that only the live version still has'
);
SELECT is(pg_temp.used_in(7), 'guide Guide: live, section | Picture', 'a section and the live version');
SELECT pg_temp.agrees('with a live version: the clean-up agrees');

-- "Delete anyway" is for images that only old versions use.
SELECT throws_ok($$ DELETE FROM cms_assets WHERE id = pg_temp.image(9) $$, 'cms_invalid: this image is still used',
  'a plain delete still counts old versions');
SELECT is(cms_delete_asset_from_versions(pg_temp.image(9)), 'cms/used-in/9.png', 'an image of an old version goes, and its key comes back');
SELECT is(cms_delete_asset_from_versions(pg_temp.image(9)), NULL, 'a second time there is nothing to delete');
SELECT is(
  ARRAY(SELECT n FROM generate_series(1, 8) n WHERE pg_temp.refused(n)), ARRAY[1, 2, 3, 4, 5, 6, 7, 8],
  'an image in use anywhere else stays: avatars, the trash, sections, a live version and a draft'
);
SELECT throws_ok($$ DELETE FROM cms_assets WHERE id = pg_temp.image(11) $$, 'cms_invalid: this image is still used',
  'the exception is over after the function');
SELECT lives_ok(
  $$ SELECT cms_restore_revision(pg_temp.post(3), NULL, 0,
       (SELECT id FROM cms_revisions WHERE content_id = pg_temp.post(3) AND snapshot ? 'cover_asset_id')) $$,
  'the version it was in can still be restored'
);
SELECT is((SELECT cover_asset_id FROM cms_content WHERE id = pg_temp.post(3)), NULL, 'without the image');
SELECT is((SELECT og_asset_id FROM cms_content WHERE id = pg_temp.post(3)), pg_temp.image(10), 'and with the others');
SELECT pg_temp.agrees('after a delete and a restore: the clean-up agrees');

SELECT is(has_function_privilege('authenticated', 'cms_asset_usage(uuid[])', 'EXECUTE'), false, 'signed-in users cannot ask');
SELECT is(has_function_privilege('authenticated', 'cms_delete_asset_from_versions(uuid)', 'EXECUTE'), false, 'nor delete');
SELECT is(has_function_privilege('anon', 'cms_asset_places()', 'EXECUTE'), false, 'nor can visitors');

SELECT * FROM finish();
ROLLBACK;
