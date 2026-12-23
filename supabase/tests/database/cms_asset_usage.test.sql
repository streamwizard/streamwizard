-- Which images something points at, read from the stored ids. This decides
-- what may be deleted, so it is compared with reading the JSON itself.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

-- The list as it was in 20261223160000, before the ids were stored.
CREATE FUNCTION pg_temp.ids_from_json() RETURNS TABLE (asset_id uuid) LANGUAGE sql STABLE AS $$
  SELECT cover_asset_id FROM public.cms_content WHERE cover_asset_id IS NOT NULL
  UNION SELECT og_asset_id FROM public.cms_content WHERE og_asset_id IS NOT NULL
  UNION SELECT avatar_asset_id FROM public.cms_authors WHERE avatar_asset_id IS NOT NULL
  UNION SELECT x FROM public.cms_content, LATERAL public.cms_jsonb_asset_ids(body) x
  UNION SELECT x FROM public.cms_guide_sections, LATERAL public.cms_jsonb_asset_ids(body) x
  UNION SELECT k::uuid FROM public.cms_content_published, LATERAL jsonb_object_keys(assets) k
  UNION SELECT x FROM public.cms_revisions, LATERAL public.cms_jsonb_asset_ids(snapshot) x;
$$;
CREATE FUNCTION pg_temp.same_as_json(p_when text) RETURNS text LANGUAGE sql AS $$
  SELECT set_eq('SELECT * FROM public.cms_referenced_asset_ids()', 'SELECT * FROM pg_temp.ids_from_json()', p_when);
$$;

CREATE FUNCTION pg_temp.image(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a8000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
-- A text with these nodes in it.
CREATE FUNCTION pg_temp.doc(VARIADIC nodes jsonb[]) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', to_jsonb(nodes));
$$;
CREATE FUNCTION pg_temp.image_node(n int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'image', 'attrs', jsonb_build_object('assetId', pg_temp.image(n), 'alt', 'x'));
$$;
CREATE FUNCTION pg_temp.is_used(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.cms_unreferenced_assets(interval '0') u WHERE u.id = pg_temp.image(n));
$$;

INSERT INTO cms_assets (id, key, mime_type, size_bytes, status, created_at)
SELECT pg_temp.image(n), 'cms/usage/' || n || '.png', 'image/png', 1, 'ready', now() - interval '1 day'
FROM generate_series(1, 30) n;

-- Each image is used in one place only, so every place has to do its own work.
INSERT INTO cms_authors (id, slug, name, avatar_asset_id, deleted_at) VALUES
  ('b8000000-0000-4000-8000-000000000001', 'usage-writer', 'Writer', pg_temp.image(1), NULL),
  ('b8000000-0000-4000-8000-000000000002', 'usage-gone', 'Gone', pg_temp.image(2), now());
INSERT INTO cms_content (id, type, title, slug, status, cover_asset_id, og_asset_id, body, deleted_at) VALUES
  ('e8000000-0000-4000-8000-000000000001', 'guide', 'Usage', 'usage', 'draft', pg_temp.image(3), pg_temp.image(4),
   pg_temp.doc(
     pg_temp.image_node(5),
     -- Twice, and deep inside another block.
     jsonb_build_object('type', 'callout', 'content', jsonb_build_array(pg_temp.image_node(5), pg_temp.image_node(6))),
     -- The other names an image can have in JSON, and capitals.
     jsonb_build_object('type', 'x', 'attrs', jsonb_build_object('asset_id', pg_temp.image(7))),
     jsonb_build_object('type', 'x', 'attrs', jsonb_build_object('cover_asset_id', upper(pg_temp.image(8)::text))),
     jsonb_build_object('type', 'x', 'attrs', jsonb_build_object('og_asset_id', pg_temp.image(9))),
     -- Not images: another name, plain text, and values that aren't an id.
     jsonb_build_object('type', 'x', 'attrs', jsonb_build_object('assetIds', pg_temp.image(20), 'id', pg_temp.image(21))),
     jsonb_build_object('type', 'text', 'text', '"assetId": "' || pg_temp.image(22) || '"'),
     '{"type":"x","attrs":{"assetId":null}}', '{"type":"x","attrs":{"assetId":7}}',
     '{"type":"x","attrs":{"assetId":""}}', '{"type":"x","attrs":{"assetId":"nope"}}',
     '{"type":"x","attrs":{"assetId":["a8000000-0000-4000-8000-000000000023"]}}'
   ), NULL),
  ('e8000000-0000-4000-8000-000000000002', 'blog', 'In the trash', 'usage-trash', 'draft', NULL, NULL,
   pg_temp.doc(pg_temp.image_node(10)), now()),
  ('e8000000-0000-4000-8000-000000000003', 'blog', 'No images', 'usage-none', 'draft', NULL, NULL, '{"type":"doc","content":[]}', NULL);
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  ('e8000000-0000-4000-8000-000000000001', 'b8000000-0000-4000-8000-000000000001');
INSERT INTO cms_guide_sections (id, content_id, title, anchor, position, body) VALUES
  ('d8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'One', 'one', 0,
   pg_temp.doc(pg_temp.image_node(11)));
INSERT INTO cms_revisions (id, content_id, kind, snapshot) VALUES
  ('f8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000003', 'manual', jsonb_build_object(
    'cover_asset_id', pg_temp.image(12), 'og_asset_id', pg_temp.image(13), 'body', pg_temp.doc(pg_temp.image_node(14)),
    'sections', jsonb_build_array(jsonb_build_object('title', 'One', 'body', pg_temp.doc(pg_temp.image_node(15)))))),
  -- An old version without the newer fields, and an empty one.
  ('f8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000003', 'autosave', '{"cover_asset_id": null}'),
  ('f8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000003', 'autosave', '{}');

SELECT pg_temp.same_as_json('drafts, sections, versions and authors: the same list');

-- A live post keeps the images it was published with.
SELECT lives_ok($$ SELECT cms_publish('e8000000-0000-4000-8000-000000000001', NULL, 0, false) $$, 'the post goes live');
UPDATE cms_content_published SET assets = assets || jsonb_build_object(pg_temp.image(16)::text, '{"key": "x"}'::jsonb)
  WHERE content_id = 'e8000000-0000-4000-8000-000000000001';
SELECT pg_temp.same_as_json('with a live post: the same list');

SELECT ok(pg_temp.is_used(n), format('in use: %s', what)) FROM (VALUES
  (1, 'an author''s avatar'), (2, 'a deleted author''s avatar'), (3, 'a cover'), (4, 'a share image'),
  (5, 'an image in a text'), (6, 'an image inside another block'), (7, 'an asset_id in a text'),
  (8, 'an id in capitals'), (9, 'an og_asset_id in a text'), (10, 'an image of a post in the trash'),
  (11, 'an image in a guide section'), (12, 'a cover of an old version'), (13, 'a share image of an old version'),
  (14, 'an image in the text of an old version'), (15, 'an image in a section of an old version'),
  (16, 'an image only the live copy has')
) place(n, what);
SELECT results_eq(
  $$ SELECT key FROM cms_unreferenced_assets(interval '0') WHERE key LIKE 'cms/usage/%' ORDER BY id $$,
  $$ SELECT 'cms/usage/' || n || '.png' FROM generate_series(17, 30) n $$,
  'everything else is free to delete, ids in plain text or under another name included'
);

-- The stored ids follow every change, also the ones the service role makes.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;
UPDATE cms_content SET body = pg_temp.doc(pg_temp.image_node(17)) WHERE id = 'e8000000-0000-4000-8000-000000000002';
UPDATE cms_guide_sections SET body = pg_temp.doc(pg_temp.image_node(18));
UPDATE cms_revisions SET snapshot = jsonb_build_object('cover_asset_id', pg_temp.image(19))
  WHERE id = 'f8000000-0000-4000-8000-000000000001';
RESET ROLE;
SELECT pg_temp.same_as_json('after edits: the same list');
SELECT is(
  ARRAY(SELECT n FROM generate_series(10, 19) n WHERE pg_temp.is_used(n)), ARRAY[11, 16, 17, 18, 19],
  'the new images are in use, the replaced ones only where the version made by publishing still has them'
);
DELETE FROM cms_revisions;
DELETE FROM cms_content WHERE id = 'e8000000-0000-4000-8000-000000000002';
SELECT pg_temp.same_as_json('after deleting versions and a post: the same list');
SELECT is(
  ARRAY(SELECT n FROM generate_series(10, 19) n WHERE pg_temp.is_used(n)), ARRAY[11, 16, 18],
  'what only they had is free, the live copy and the section keep theirs'
);

-- A save goes through the function that takes the whole row apart.
SELECT lives_ok(
  $$ SELECT cms_save_draft('e8000000-0000-4000-8000-000000000003', NULL, 0,
       jsonb_build_object('body', pg_temp.doc(pg_temp.image_node(25)), 'body_asset_ids', '[]'::jsonb),
       NULL, NULL, NULL, NULL, NULL, 'manual') $$,
  'a draft saves, whatever it says about the stored ids'
);
SELECT ok(pg_temp.is_used(25), 'its new image is in use');
SELECT is(
  (SELECT count(*)::int FROM cms_revisions WHERE snapshot ? 'body_asset_ids' OR snapshot::text LIKE '%asset_ids%'), 0,
  'the stored ids stay out of versions'
);

SELECT is(has_function_privilege('anon', 'cms_asset_id_array(jsonb)', 'EXECUTE'), false, 'visitors have no use for the ids');
SELECT is(has_function_privilege('authenticated', 'cms_asset_id_array(jsonb)', 'EXECUTE'), false, 'nor do signed-in users');

SELECT * FROM finish();
ROLLBACK;
