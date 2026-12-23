-- The focus point of an image. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(27);

CREATE FUNCTION pg_temp.image(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a7000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.post(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e7000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.doc(n int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'image',
    'attrs', jsonb_build_object('assetId', pg_temp.image(n), 'alt', 'In the text', 'size', 50))));
$$;
CREATE FUNCTION pg_temp.live_focus(p int, n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', a->>'focus_x', a->>'focus_y')
  FROM (SELECT assets->(pg_temp.image(n)::text) AS a FROM public.cms_content_published WHERE content_id = pg_temp.post(p)) x;
$$;
CREATE FUNCTION pg_temp.focus(n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', focus_x, focus_y) FROM public.cms_assets WHERE id = pg_temp.image(n);
$$;
-- The slugs of the refreshes that came back, "tags" for the one without a post.
CREATE FUNCTION pg_temp.refreshed(v jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(coalesce(x->'after'->>'slug', 'tags') ORDER BY coalesce(x->'after'->>'slug', 'tags')) FROM jsonb_array_elements(v) x;
$$;

-- 1: cover, share image and avatar. 2: only in a text. 3: a cover that stays as it is.
-- 11 and 13: new files, the first of about the same shape, the other not.
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  (pg_temp.image(1), 'cms/f/1.png', 'image/png', 10, 1600, 900, 'Cover', 'ready'),
  (pg_temp.image(2), 'cms/f/2.png', 'image/png', 10, 400, 300, 'Text', 'ready'),
  (pg_temp.image(3), 'cms/f/3.png', 'image/png', 10, 400, 300, 'Other', 'ready'),
  (pg_temp.image(4), 'cms/f/4.png', 'image/png', 10, 400, 300, 'Waiting', 'pending'),
  (pg_temp.image(11), 'cms/f/11.png', 'image/png', 10, 1366, 768, '', 'pending'),
  (pg_temp.image(13), 'cms/f/13.png', 'image/png', 10, 900, 1600, '', 'pending');
INSERT INTO cms_authors (id, slug, name, avatar_asset_id) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'focus-writer', 'Writer', pg_temp.image(1));
INSERT INTO cms_content (id, type, title, slug, cover_asset_id, og_asset_id, body) VALUES
  (pg_temp.post(1), 'blog', 'Cover', 'focus-cover', pg_temp.image(1), NULL, pg_temp.doc(2)),
  (pg_temp.post(2), 'blog', 'Shared', 'focus-shared', pg_temp.image(3), pg_temp.image(1), pg_temp.doc(2)),
  (pg_temp.post(3), 'blog', 'Text', 'focus-text', pg_temp.image(3), NULL, pg_temp.doc(1));
INSERT INTO cms_content_authors (content_id, author_id)
SELECT pg_temp.post(n), 'b7000000-0000-4000-8000-000000000001' FROM generate_series(1, 3) n;
SELECT cms_publish(pg_temp.post(n), NULL, 0, false) FROM generate_series(1, 3) n;
DELETE FROM cms_revalidate_queue;

SELECT is(pg_temp.focus(1), '50 50', 'an image starts in the middle');
SELECT is(pg_temp.live_focus(1, 1), '50 50', 'and is published with that');
SELECT throws_ok($$ UPDATE cms_assets SET focus_x = 101 WHERE id = pg_temp.image(1) $$, '23514', NULL, 'over 100 percent is no point');
SELECT throws_ok($$ UPDATE cms_assets SET focus_y = -1 WHERE id = pg_temp.image(1) $$, '23514', NULL, 'nor is one below 0');

CREATE TEMP TABLE before AS
  SELECT c.id, to_jsonb(c) AS post, to_jsonb(p) - 'assets' AS live
  FROM cms_content c JOIN cms_content_published p ON p.content_id = c.id;
CREATE TEMP TABLE r (step text, v jsonb);

INSERT INTO r SELECT 'cover', cms_set_asset_focus(pg_temp.image(1), 20, 80, ARRAY['tax']);
SELECT is(pg_temp.focus(1), '20 80', 'the image has its point');
SELECT is(pg_temp.live_focus(1, 1), '20 80', 'and so has a live cover');
SELECT is(pg_temp.live_focus(2, 1), '20 80', 'a live share image');
SELECT is(pg_temp.live_focus(3, 1), '20 80', 'and a live text, for when it becomes a cover');
SELECT is(pg_temp.live_focus(2, 3), '50 50', 'another image in the same post stays');
SELECT results_eq(
  $$ SELECT c.id, to_jsonb(c), to_jsonb(p) - 'assets' FROM cms_content c JOIN cms_content_published p ON p.content_id = c.id ORDER BY 1 $$,
  $$ SELECT id, post, live FROM before ORDER BY 1 $$,
  'nothing else moves: no lock_version, so no conflict, and no date');

-- The refresh.
SELECT is((SELECT pg_temp.refreshed(v) FROM r WHERE step = 'cover'), ARRAY['focus-cover', 'focus-shared', 'tags'],
  'every page that crops the image is refreshed, and the authors');
SELECT results_eq(
  $$ SELECT (x->>'refresh_id')::bigint, nullif(x->'after', 'null') FROM r, LATERAL jsonb_array_elements(v) x WHERE step = 'cover' ORDER BY 1 $$,
  $$ SELECT id, after FROM cms_revalidate_queue ORDER BY 1 $$,
  'each queued under the id that came back');
SELECT is((SELECT tags FROM cms_revalidate_queue WHERE after IS NULL), ARRAY['tax'], 'with the tags it was given');

DELETE FROM cms_revalidate_queue;
SELECT is(cms_set_asset_focus(pg_temp.image(1), 20, 80, ARRAY['tax']), '[]'::jsonb, 'the same point again changes nothing');
SELECT is((SELECT count(*)::int FROM cms_revalidate_queue), 0, 'and queues nothing');
SELECT is(cms_set_asset_focus(pg_temp.image(2), 10, 10, ARRAY['tax']), '[]'::jsonb, 'an image in a text is shown whole: no page to refresh');
SELECT is(pg_temp.live_focus(1, 2), '10 10', 'but the live post knows its point');
SELECT throws_ok($$ SELECT cms_set_asset_focus(pg_temp.image(4), 1, 1, '{}') $$, 'cms_not_found', 'an upload that is not finished has none');
SELECT throws_ok($$ SELECT cms_set_asset_focus(pg_temp.image(20), 1, 1, '{}') $$, 'cms_not_found', 'nor has an image that is gone');

-- Publishing reads the image as it is now.
SELECT cms_publish(pg_temp.post(1), NULL, NULL, false);
SELECT is(pg_temp.live_focus(1, 1), '20 80', 'an update of the post keeps the point');

-- Another file.
SELECT cms_replace_asset(pg_temp.image(1), pg_temp.image(11));
SELECT is(pg_temp.focus(1), '20 80', 'a new file of the same shape keeps the point');
SELECT cms_replace_asset(pg_temp.image(1), pg_temp.image(13));
SELECT is(pg_temp.focus(1), '50 50', 'one of another shape goes back to the middle');
SELECT is(pg_temp.live_focus(1, 1), '50 50', 'on live pages too');
SELECT cms_set_asset_focus(pg_temp.image(1), 30, 30, '{}');
SELECT cms_replace_asset(pg_temp.image(1), pg_temp.image(13));
SELECT is(pg_temp.focus(1), '30 30', 'asking for the same replacement again leaves a newer point alone');

SELECT is(has_function_privilege('authenticated', 'cms_set_asset_focus(uuid, integer, integer, text[])', 'EXECUTE'), false, 'signed-in users cannot set it');
SELECT is(has_function_privilege('anon', 'cms_set_asset_focus(uuid, integer, integer, text[])', 'EXECUTE'), false, 'nor can visitors');
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO anon;
SET LOCAL ROLE anon;
SELECT is((SELECT concat_ws(' ', focus_x, focus_y) FROM cms_assets WHERE id = pg_temp.image(1)), '30 30', 'the site can read that of an avatar');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
