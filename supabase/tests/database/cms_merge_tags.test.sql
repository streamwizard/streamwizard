-- Merging one tag into another, on drafts and on live posts. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

INSERT INTO cms_authors (id, slug, name) VALUES ('b6400000-0000-4000-8000-000000000001', 'merge-author', 'Merge author');
INSERT INTO cms_categories (id, slug, name) VALUES ('c6400000-0000-4000-8000-000000000001', 'merge-topic', 'Merge topic');
-- d…3 is merged into d…1; d…2 and d…4 are bystanders on either side of it.
INSERT INTO cms_tags (id, slug, name) VALUES
  ('d6400000-0000-4000-8000-000000000001', 'merge-target', 'Target'),
  ('d6400000-0000-4000-8000-000000000002', 'merge-other', 'Other'),
  ('d6400000-0000-4000-8000-000000000003', 'merge-source', 'Source'),
  ('d6400000-0000-4000-8000-000000000004', 'merge-unused', 'Unused');
INSERT INTO cms_content (id, type, title, slug, body_text) VALUES
  ('e6400000-0000-4000-8000-000000000001', 'blog', 'Live, source tag', 'merge-live', 'one'),
  ('e6400000-0000-4000-8000-000000000002', 'guide', 'Live, both tags', 'merge-both', 'two'),
  ('e6400000-0000-4000-8000-000000000003', 'blog', 'Live, another tag', 'merge-bystander', 'three'),
  ('e6400000-0000-4000-8000-000000000004', 'blog', 'Draft, source tag', 'merge-draft', 'four'),
  ('e6400000-0000-4000-8000-000000000005', 'blog', 'Live, tag off in the draft', 'merge-untagged', 'five');
INSERT INTO cms_content_authors (content_id, author_id)
SELECT id, 'b6400000-0000-4000-8000-000000000001' FROM cms_content WHERE slug LIKE 'merge-%';
INSERT INTO cms_content_categories (content_id, category_id) VALUES
  ('e6400000-0000-4000-8000-000000000001', 'c6400000-0000-4000-8000-000000000001');
INSERT INTO cms_content_tags (content_id, tag_id) VALUES
  ('e6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002'),
  ('e6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000003'),
  ('e6400000-0000-4000-8000-000000000002', 'd6400000-0000-4000-8000-000000000001'),
  ('e6400000-0000-4000-8000-000000000002', 'd6400000-0000-4000-8000-000000000003'),
  ('e6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-000000000002'),
  ('e6400000-0000-4000-8000-000000000004', 'd6400000-0000-4000-8000-000000000003'),
  ('e6400000-0000-4000-8000-000000000005', 'd6400000-0000-4000-8000-000000000003');
SELECT cms_publish(id, NULL, NULL, false) FROM cms_content WHERE slug LIKE 'merge-%' AND slug <> 'merge-draft';
-- Taken off in the working copy after publishing: only the live copy still has it.
DELETE FROM cms_content_tags WHERE content_id = 'e6400000-0000-4000-8000-000000000005';
-- now() stands still in a transaction, so give the live posts an earlier moment
-- to see that nothing moves. The trigger would set updated_at itself.
ALTER TABLE cms_content DISABLE TRIGGER cms_content_updated_at;
UPDATE cms_content SET updated_at = '2026-01-01' WHERE slug LIKE 'merge-%';
ALTER TABLE cms_content ENABLE TRIGGER cms_content_updated_at;
UPDATE cms_content_published SET snapshot_at = '2026-01-01', content_updated_at = '2026-01-01' WHERE slug LIKE 'merge-%';
CREATE TEMP TABLE before_merge AS SELECT * FROM cms_content WHERE slug LIKE 'merge-%';
CREATE TEMP TABLE live_before AS SELECT * FROM cms_content_published WHERE slug LIKE 'merge-%';
CREATE TEMP TABLE revisions_before AS SELECT r.* FROM cms_revisions r JOIN before_merge b ON b.id = r.content_id;

-- Refusals change nothing ----------------------------------------------------
SELECT throws_ok(
  $$SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-000000000003')$$,
  'P0001', 'cms_invalid: a tag can''t be merged into itself', 'a tag into itself is refused');
SELECT throws_ok(
  $$SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-00000000ffff')$$,
  'P0001', 'cms_not_found', 'a target that is gone is refused');
SELECT throws_ok(
  $$SELECT cms_merge_tags('d6400000-0000-4000-8000-00000000ffff', 'd6400000-0000-4000-8000-000000000001')$$,
  'P0001', 'cms_not_found', 'a source that is gone is refused');
SELECT is((SELECT count(*)::int FROM cms_content_tags WHERE tag_id = 'd6400000-0000-4000-8000-000000000003'), 3, 'a refused merge leaves the tag on its posts');

-- The merge, as the role web-admin uses ---------------------------------------
SET LOCAL ROLE service_role;
CREATE TEMP TABLE r AS SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-000000000001') AS v;
RESET ROLE;

SELECT is((SELECT tag_ids FROM cms_content_published WHERE slug = 'merge-live'),
  ARRAY['d6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002']::uuid[], 'the live post has the target tag, in id order');
SELECT is((SELECT tag_ids FROM cms_content_published WHERE slug = 'merge-both'),
  ARRAY['d6400000-0000-4000-8000-000000000001']::uuid[], 'a live post with both tags has the target once');
SELECT is((SELECT tag_ids FROM cms_content_published WHERE slug = 'merge-untagged'),
  ARRAY['d6400000-0000-4000-8000-000000000001']::uuid[], 'a live copy is followed even when its draft dropped the tag');
SELECT is((SELECT tag_ids FROM cms_content_published WHERE slug = 'merge-bystander'),
  ARRAY['d6400000-0000-4000-8000-000000000002']::uuid[], 'other live posts keep their tags');
SELECT results_eq(
  $$SELECT c.slug, array_agg(t.slug ORDER BY t.slug) FROM cms_content c
    JOIN cms_content_tags x ON x.content_id = c.id JOIN cms_tags t ON t.id = x.tag_id
    WHERE c.slug LIKE 'merge-%' GROUP BY c.slug ORDER BY c.slug$$,
  $$VALUES ('merge-both', ARRAY['merge-target']), ('merge-bystander', ARRAY['merge-other']),
           ('merge-draft', ARRAY['merge-target']), ('merge-live', ARRAY['merge-other', 'merge-target'])$$,
  'the working copies have the target tag');
SELECT is_empty($$SELECT 1 FROM cms_tags WHERE slug = 'merge-source'$$, 'the merged tag is deleted');
SELECT is((SELECT count(*)::int FROM cms_tags WHERE slug LIKE 'merge-%'), 3, 'no other tag is');

-- Nobody edited anything -------------------------------------------------------
SELECT results_eq(
  $$SELECT id, lock_version, updated_at, updated_by FROM cms_content WHERE slug LIKE 'merge-%' ORDER BY id$$,
  $$SELECT id, lock_version, updated_at, updated_by FROM before_merge ORDER BY id$$,
  'no working copy is touched: lock version and edit time stand');
SELECT results_eq(
  $$SELECT content_id, to_jsonb(p) - 'tag_ids' FROM cms_content_published p WHERE slug LIKE 'merge-%' ORDER BY 1$$,
  $$SELECT content_id, to_jsonb(p) - 'tag_ids' FROM live_before p ORDER BY 1$$,
  'only the tags change in the live copies');
SELECT lives_ok(
  $$SELECT cms_save_draft('e6400000-0000-4000-8000-000000000001', NULL,
      (SELECT lock_version FROM before_merge WHERE slug = 'merge-live'), '{}'::jsonb, p_revision => 'none')$$,
  'an editor opened before the merge can still save');

-- What to refresh --------------------------------------------------------------
SELECT is((SELECT jsonb_array_length(v) FROM r), 3, 'one entry per live post that changed');
SELECT is((SELECT v->0->'before' FROM r), '{
  "id": "e6400000-0000-4000-8000-000000000001", "type": "blog",
  "category_ids": ["c6400000-0000-4000-8000-000000000001"],
  "tag_ids": ["d6400000-0000-4000-8000-000000000002", "d6400000-0000-4000-8000-000000000003"],
  "author_ids": ["b6400000-0000-4000-8000-000000000001"], "noindex": false}'::jsonb, 'the footprint before has the old tag');
SELECT is((SELECT v->0->'after' FROM r), '{
  "id": "e6400000-0000-4000-8000-000000000001", "type": "blog",
  "category_ids": ["c6400000-0000-4000-8000-000000000001"],
  "tag_ids": ["d6400000-0000-4000-8000-000000000001", "d6400000-0000-4000-8000-000000000002"],
  "author_ids": ["b6400000-0000-4000-8000-000000000001"], "noindex": false}'::jsonb, 'the footprint after has the new one');

-- History ----------------------------------------------------------------------
SELECT results_eq(
  $$SELECT id, snapshot FROM cms_revisions WHERE id IN (SELECT id FROM revisions_before) ORDER BY id$$,
  $$SELECT id, snapshot FROM revisions_before ORDER BY id$$,
  'stored revisions are left as they were');
SELECT cms_restore_revision('e6400000-0000-4000-8000-000000000001', NULL, NULL,
  (SELECT id FROM revisions_before WHERE content_id = 'e6400000-0000-4000-8000-000000000001'));
SELECT results_eq(
  $$SELECT tag_id FROM cms_content_tags WHERE content_id = 'e6400000-0000-4000-8000-000000000001' ORDER BY tag_id$$,
  ARRAY['d6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002']::uuid[],
  'restoring an older revision brings the target tag back in place of the merged one');
SELECT is((SELECT tag_ids FROM cms_content_published WHERE slug = 'merge-live'),
  ARRAY['d6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002']::uuid[], 'and the live post keeps the target until the next update');

SELECT is(cms_merge_tags('d6400000-0000-4000-8000-000000000004', 'd6400000-0000-4000-8000-000000000001'), '[]'::jsonb,
  'a tag without posts merges with nothing to refresh');

-- A post that was open during the merge -----------------------------------------
CREATE TEMP TABLE open_save AS SELECT cms_save_draft('e6400000-0000-4000-8000-000000000004', NULL, NULL, '{"title": "Still open"}'::jsonb,
  p_tag_ids => ARRAY['d6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-000000000002']::uuid[]) AS v;
SELECT results_eq(
  $$SELECT tag_id FROM cms_content_tags WHERE content_id = 'e6400000-0000-4000-8000-000000000004' ORDER BY tag_id$$,
  ARRAY['d6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002']::uuid[],
  'a save that still names the merged tag gives the post the target');
SELECT is((SELECT v->'left_out' FROM open_save),
  '{"merged_tags": [{"from": "d6400000-0000-4000-8000-000000000003", "id": "d6400000-0000-4000-8000-000000000001", "name": "Target"}]}'::jsonb,
  'and says which tag took its place');

-- The target is merged on: the first tag follows it all the way.
SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002');
SELECT cms_save_draft('e6400000-0000-4000-8000-000000000004', NULL, NULL, '{}'::jsonb,
  p_tag_ids => ARRAY['d6400000-0000-4000-8000-000000000003', 'd6400000-0000-4000-8000-000000000001', 'd6400000-0000-4000-8000-000000000002']::uuid[]);
SELECT results_eq(
  $$SELECT tag_id FROM cms_content_tags WHERE content_id = 'e6400000-0000-4000-8000-000000000004'$$,
  ARRAY['d6400000-0000-4000-8000-000000000002']::uuid[],
  'after a second merge the post has the last target, once');

DELETE FROM cms_tags WHERE id = 'd6400000-0000-4000-8000-000000000002';
SELECT is(cms_save_draft('e6400000-0000-4000-8000-000000000004', NULL, NULL, '{}'::jsonb,
    p_tag_ids => ARRAY['d6400000-0000-4000-8000-000000000003']::uuid[])->'left_out',
  '{"tag_ids": ["d6400000-0000-4000-8000-000000000003"]}'::jsonb, 'once the target is deleted too, the tag is left out');

SELECT ok(NOT has_table_privilege('anon', 'public.cms_merged_tags', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.cms_merged_tags', 'SELECT'),
  'only the service role reads the merges');

-- Who may call it ---------------------------------------------------------------
SELECT ok(has_function_privilege('service_role', 'public.cms_merge_tags(uuid, uuid, text[])', 'EXECUTE'), 'the service role can merge');
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000002', 'd6400000-0000-4000-8000-000000000001')$$, '42501', NULL, 'anon cannot merge');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT cms_merge_tags('d6400000-0000-4000-8000-000000000002', 'd6400000-0000-4000-8000-000000000001')$$, '42501', NULL, 'authenticated cannot merge');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
