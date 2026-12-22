-- Saving a post that still names something deleted. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (split_part(p, ' ', 1) || '900000-0000-4000-8000-00000000000' || split_part(p, ' ', 2))::uuid;
$$;
INSERT INTO cms_authors (id, slug, name) VALUES (pg_temp.u('b9 1'), 'pgtap-one', 'One'), (pg_temp.u('b9 2'), 'pgtap-two', 'Two');
INSERT INTO cms_categories (id, slug, name) VALUES
  (pg_temp.u('c9 1'), 'pgtap-a', 'A'), (pg_temp.u('c9 2'), 'pgtap-b', 'B'), (pg_temp.u('c9 3'), 'pgtap-c', 'C');
INSERT INTO cms_tags (id, slug, name) VALUES (pg_temp.u('d9 1'), 'pgtap-alerts', 'Alerts'), (pg_temp.u('d9 2'), 'pgtap-obs', 'OBS');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status)
  SELECT pg_temp.u('a9 ' || n), 'cms/pgtap/' || n || '.png', 'image/png', 100, 16, 9, 'x', 'ready' FROM generate_series(1, 5) n;
INSERT INTO cms_content (id, type, title, slug) VALUES
  (pg_temp.u('e9 1'), 'guide', 'Open', 'pgtap-open'), (pg_temp.u('e9 2'), 'blog', 'Related', 'pgtap-related'),
  (pg_temp.u('e9 3'), 'blog', 'Second', 'pgtap-second');

CREATE FUNCTION pg_temp.doc(p_asset uuid) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', jsonb_build_array(
    jsonb_build_object('type', 'image', 'attrs', jsonb_build_object('assetId', p_asset))));
$$;
-- What an open editor sends: everything it was opened with, and a new title.
CREATE FUNCTION pg_temp.save(p_title text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(
    pg_temp.u('e9 1'), NULL, NULL,
    jsonb_build_object(
      'title', p_title, 'cover_asset_id', pg_temp.u('a9 1'), 'og_asset_id', pg_temp.u('a9 2'),
      'body', pg_temp.doc(pg_temp.u('a9 3')), 'primary_category_id', pg_temp.u('c9 2')),
    jsonb_build_array(jsonb_build_object('title', 'Step', 'anchor', 'step', 'body', pg_temp.doc(pg_temp.u('a9 4')))),
    ARRAY[pg_temp.u('b9 1'), pg_temp.u('b9 2')],
    ARRAY[pg_temp.u('c9 2'), pg_temp.u('c9 3'), pg_temp.u('c9 1')],
    ARRAY[pg_temp.u('d9 1'), pg_temp.u('d9 2')],
    ARRAY[pg_temp.u('e9 2'), pg_temp.u('e9 3')]
  );
$$;

-- An image the post starts using is locked by the save ------------------------
CREATE FUNCTION pg_temp.locked() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM cms_assets
  WHERE key LIKE 'cms/pgtap/%' AND xmax = pg_current_xact_id()::xid;
$$;
SELECT is(pg_temp.locked(), NULL, 'no image is locked yet');
SELECT is(pg_temp.save('First')->'left_out', '{}'::jsonb, 'nothing is left out when everything exists');
SELECT is(pg_temp.locked(), '1234', 'the save locks the cover, the social image and the images in the text and the sections');

-- A used image can't be deleted, an unused one can ------------------------------
SELECT throws_ok($$DELETE FROM cms_assets WHERE id = pg_temp.u('a9 1')$$, 'P0001', 'cms_invalid: this image is still used', 'a cover can''t be deleted');
SELECT throws_ok($$DELETE FROM cms_assets WHERE id = pg_temp.u('a9 4')$$, 'P0001', 'cms_invalid: this image is still used', 'nor an image in a section');
SELECT lives_ok($$DELETE FROM cms_assets WHERE id = pg_temp.u('a9 5')$$, 'an unused image can');

-- Someone deletes things while the post is open ---------------------------------
DELETE FROM cms_tags WHERE id = pg_temp.u('d9 1');
DELETE FROM cms_categories WHERE id = pg_temp.u('c9 2');
DELETE FROM cms_content WHERE id = pg_temp.u('e9 2');
DELETE FROM cms_content_authors WHERE author_id = pg_temp.u('b9 1');
DELETE FROM cms_authors WHERE id = pg_temp.u('b9 1');
-- Images that were gone before the post used them: past the trigger above.
ALTER TABLE cms_assets DISABLE TRIGGER cms_assets_refuse_used_delete;
DELETE FROM cms_assets WHERE id IN (pg_temp.u('a9 1'), pg_temp.u('a9 3'));
ALTER TABLE cms_assets ENABLE TRIGGER cms_assets_refuse_used_delete;

CREATE TEMP TABLE r AS SELECT pg_temp.save('Second') AS v;
SELECT is((SELECT title FROM cms_content WHERE id = pg_temp.u('e9 1')), 'Second', 'the rest is saved');
SELECT is((SELECT v->'left_out' FROM r), jsonb_build_object(
  'author_ids', jsonb_build_array(pg_temp.u('b9 1')),
  'category_ids', jsonb_build_array(pg_temp.u('c9 2')),
  'tag_ids', jsonb_build_array(pg_temp.u('d9 1')),
  'related_ids', jsonb_build_array(pg_temp.u('e9 2')),
  'image_ids', jsonb_build_array(pg_temp.u('a9 1'), pg_temp.u('a9 3'))
), 'and it says what was left out');
SELECT ok((SELECT v ? 'lock_version' AND v ? 'updated_at' FROM r), 'the rest of the answer is the same');
SELECT is((SELECT array_agg(tag_id) FROM cms_content_tags WHERE content_id = pg_temp.u('e9 1')), ARRAY[pg_temp.u('d9 2')], 'the other tag stays');
SELECT is((SELECT count(*)::int FROM cms_content_categories WHERE content_id = pg_temp.u('e9 1')), 2, 'the other categories stay');
SELECT is((SELECT primary_category_id FROM cms_content WHERE id = pg_temp.u('e9 1')), pg_temp.u('c9 3'), 'the first category that is left is the main one');
SELECT results_eq(
  $$SELECT author_id, position FROM cms_content_authors WHERE content_id = pg_temp.u('e9 1')$$,
  $$VALUES (pg_temp.u('b9 2'), 0::smallint)$$, 'the author who is left moves up');
SELECT results_eq(
  $$SELECT related_id, position FROM cms_related_content WHERE content_id = pg_temp.u('e9 1')$$,
  $$VALUES (pg_temp.u('e9 3'), 0::smallint)$$, 'and so does the related post');
SELECT is((SELECT cover_asset_id FROM cms_content WHERE id = pg_temp.u('e9 1')), NULL, 'the cover is cleared');
SELECT is((SELECT og_asset_id FROM cms_content WHERE id = pg_temp.u('e9 1')), pg_temp.u('a9 2'), 'the social image stays');
SELECT is((SELECT body FROM cms_content WHERE id = pg_temp.u('e9 1')), pg_temp.doc(pg_temp.u('a9 3')), 'the text is stored as it was sent');

-- The last category goes too, and a save that doesn't send categories -----------
DELETE FROM cms_categories WHERE id IN (pg_temp.u('c9 1'), pg_temp.u('c9 3'));
SELECT lives_ok($$SELECT pg_temp.save('Third')$$, 'saving works without any category left');
SELECT is((SELECT primary_category_id FROM cms_content WHERE id = pg_temp.u('e9 1')), NULL, 'and then there is no main one');
SELECT lives_ok(
  $$SELECT cms_save_draft(pg_temp.u('e9 1'), NULL, NULL, jsonb_build_object('primary_category_id', pg_temp.u('c9 2')))$$,
  'a deleted main category on its own is left out as well');
SELECT is(
  cms_save_draft(pg_temp.u('e9 1'), NULL, NULL, '{"title": "Fourth", "cover_asset_id": null, "og_asset_id": null, "body": {"type": "doc", "content": []}}')->'left_out',
  '{}'::jsonb, 'fields that aren''t sent or are empty are not left out');
SELECT is((SELECT array_agg(tag_id) FROM cms_content_tags WHERE content_id = pg_temp.u('e9 1')), ARRAY[pg_temp.u('d9 2')], 'and tags that aren''t sent stay');

SELECT * FROM finish();
ROLLBACK;
