-- Putting a draft back to what is on the site. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a1780000-0000-4000-8000-000000000001', 'sw678-alex@test.local', '{"provider":"email"}', '{}'),
  ('a1780000-0000-4000-8000-000000000002', 'sw678-sam@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b1780000-0000-4000-8000-000000000001', 'd-author', 'Author');
INSERT INTO cms_categories (id, slug, name) VALUES ('c1780000-0000-4000-8000-000000000001', 'd-obs', 'OBS');
INSERT INTO cms_tags (id, slug, name) VALUES
  ('d1780000-0000-4000-8000-000000000001', 'd-old', 'Old'), ('d1780000-0000-4000-8000-000000000002', 'd-new', 'New'),
  ('d1780000-0000-4000-8000-000000000003', 'd-gone', 'Gone soon');
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  ('fa780000-0000-4000-8000-000000000001', 'cms/pgtap/discard-1.png', 'image/png', 100, 16, 9, 'x', 'ready'),
  ('fa780000-0000-4000-8000-000000000002', 'cms/pgtap/discard-2.png', 'image/png', 100, 16, 9, 'x', 'ready');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e1780000-0000-4000-8000-000000000001', 'guide', '', 'd-guide'),
  ('e1780000-0000-4000-8000-000000000002', 'blog', 'Never live', 'd-never'),
  ('e1780000-0000-4000-8000-000000000003', 'blog', 'Related', 'd-related'),
  ('e1780000-0000-4000-8000-000000000004', 'blog', '', 'd-gone');

CREATE FUNCTION pg_temp.id(p_post int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e1780000-0000-4000-8000-00000000000' || p_post)::uuid;
$$;
CREATE FUNCTION pg_temp.post(p_post int) RETURNS cms_content LANGUAGE sql AS $$
  SELECT * FROM cms_content WHERE id = pg_temp.id(p_post);
$$;
CREATE FUNCTION pg_temp.discard(p_post int, p_actor int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_discard_changes(
    pg_temp.id(p_post), ('a1780000-0000-4000-8000-00000000000' || p_actor)::uuid, (pg_temp.post(p_post)).lock_version);
$$;
CREATE FUNCTION pg_temp.unpublished(p_post int) RETURNS boolean LANGUAGE sql AS $$
  SELECT (pg_temp.post(p_post)).draft_saved_at > snapshot_at FROM cms_content_published WHERE content_id = pg_temp.id(p_post);
$$;
-- The test runs in one transaction, so what is live moves back in time instead.
CREATE FUNCTION pg_temp.publish(p_post int) RETURNS void LANGUAGE sql AS $$
  SELECT cms_publish(pg_temp.id(p_post), NULL, NULL);
  UPDATE cms_revisions SET created_at = created_at - interval '1 hour' WHERE content_id = pg_temp.id(p_post);
  UPDATE cms_content_published SET snapshot_at = snapshot_at - interval '1 hour' WHERE content_id = pg_temp.id(p_post);
  UPDATE cms_content SET draft_saved_at = now() - interval '2 hours' WHERE id = pg_temp.id(p_post);
$$;
CREATE TEMP TABLE r (n serial, v jsonb);

-- A guide with everything set, live ---------------------------------------------
SELECT cms_save_draft(pg_temp.id(1), 'a1780000-0000-4000-8000-000000000001', NULL, '{
  "title": "Live title", "summary": "Live summary", "slug": "d-live", "canonical_url": "https://example.com/a", "noindex": true,
  "is_featured": true, "pinned_rank": 3, "comments_enabled": false, "difficulty": "beginner", "body_text": "Live text",
  "excerpt": "Live excerpt", "cover_asset_id": "fa780000-0000-4000-8000-000000000001",
  "primary_category_id": "c1780000-0000-4000-8000-000000000001",
  "body": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Live text"}]}]}
}', '[
  {"id": "f1780000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body_text": "First"},
  {"id": "f1780000-0000-4000-8000-000000000002", "title": "Two", "anchor": "two", "body_text": "Second"}
]', '{b1780000-0000-4000-8000-000000000001}', '{c1780000-0000-4000-8000-000000000001}',
  '{d1780000-0000-4000-8000-000000000001}', '{e1780000-0000-4000-8000-000000000003}');
SELECT pg_temp.publish(1);
CREATE TEMP TABLE live AS SELECT to_jsonb(p) AS v, cms_content_snapshot(p.content_id) AS draft FROM cms_content_published p WHERE content_id = pg_temp.id(1);

CREATE FUNCTION pg_temp.edit_all() RETURNS void LANGUAGE sql AS $$
  SELECT cms_save_draft(pg_temp.id(1), 'a1780000-0000-4000-8000-000000000002', NULL, '{
    "title": "Edited", "summary": null, "slug": "d-edited", "canonical_url": null, "noindex": false, "is_featured": false,
    "pinned_rank": null, "comments_enabled": true, "difficulty": null, "body_text": "Edited", "cover_asset_id": null,
    "body": {"type": "doc", "content": []}
  }', '[{"id": "f1780000-0000-4000-8000-000000000002", "title": "Two, edited", "anchor": "two", "body_text": "x"}]', '{}', '{}', '{}', '{}');
$$;
SELECT pg_temp.edit_all();
UPDATE cms_content SET review_state = 'approved', reviewed_at = now(), reviewed_by = 'a1780000-0000-4000-8000-000000000001' WHERE id = pg_temp.id(1);
SELECT is(pg_temp.unpublished(1), true, 'an edited draft has unpublished changes');
CREATE TEMP TABLE edited AS SELECT cms_content_snapshot(pg_temp.id(1)) AS v, (pg_temp.post(1)).lock_version, (pg_temp.post(1)).content_version;

INSERT INTO r (v) SELECT pg_temp.discard(1);
SELECT is(cms_content_snapshot(pg_temp.id(1)), (SELECT draft FROM live), 'the draft is what was published, settings, address and sections included');
SELECT is(pg_temp.unpublished(1), false, 'and has no unpublished changes');
SELECT is((SELECT to_jsonb(p) FROM cms_content_published p WHERE content_id = pg_temp.id(1)), (SELECT v FROM live), 'nothing on the site changed');
SELECT is((pg_temp.post(1)).status, 'published', 'it is still live');
SELECT is((SELECT count(*)::int FROM cms_slug_redirects WHERE content_id = pg_temp.id(1)), 0, 'the address it never had on the site redirects nowhere');
SELECT is((pg_temp.post(1)).review_state, 'none', 'there is nothing left to review');
SELECT results_eq('SELECT (pg_temp.post(1)).reviewed_at, (pg_temp.post(1)).reviewed_by', 'SELECT NULL::timestamptz, NULL::uuid', 'also not by anyone');
SELECT is((SELECT (v->>'lock_version')::int FROM r), (SELECT lock_version + 1 FROM edited), 'it returns the new lock version');
SELECT is((SELECT (v->>'content_version')::int FROM r), (SELECT content_version + 1 FROM edited), 'and the new version of the text');
SELECT is((SELECT v->'left_out' FROM r), '{}'::jsonb, 'nothing was left out');
SELECT results_eq(
  $$SELECT kind, snapshot, created_by FROM cms_revisions WHERE id = (SELECT (v->>'kept_revision_id')::uuid FROM r)$$,
  $$SELECT 'restore', v, 'a1780000-0000-4000-8000-000000000002'::uuid FROM edited$$,
  'the draft it replaced is in the history, under who wrote it');

-- And back again -----------------------------------------------------------------
SELECT cms_restore_revision(pg_temp.id(1), NULL, (pg_temp.post(1)).lock_version, (SELECT (v->>'kept_revision_id')::uuid FROM r),
  '{slug,canonical_url,noindex,is_featured,pinned_rank,comments_enabled}');
SELECT is(cms_content_snapshot(pg_temp.id(1)), (SELECT v FROM edited), 'restoring that version undoes it');
SELECT is(pg_temp.unpublished(1), true, 'and the changes are unpublished again');

-- An editor that is still open -------------------------------------------------------
-- It saved last, so its next save would normally go through whatever version it was written on.
SELECT cms_save_draft(pg_temp.id(1), 'a1780000-0000-4000-8000-000000000002', NULL, '{"title": "Typed"}',
  p_expected_content_version => (pg_temp.post(1)).content_version, p_editor_id => 'ed780000-0000-4000-8000-000000000001', p_save_number => 1);
CREATE TEMP TABLE open_at AS SELECT (pg_temp.post(1)).content_version AS v;
SELECT pg_temp.discard(1);
SELECT throws_ok($$SELECT cms_save_draft(pg_temp.id(1), NULL, NULL, '{"title": "Typed on"}',
  p_expected_content_version => (SELECT v FROM open_at), p_editor_id => 'ed780000-0000-4000-8000-000000000001', p_save_number => 2)$$,
  'P0001', 'cms_conflict', 'a late save doesn''t bring the discarded text back');
SELECT is((pg_temp.post(1)).title, 'Live title', 'the draft stays as it is on the site');

-- Nothing to discard -------------------------------------------------------------------
CREATE TEMP TABLE same AS SELECT (pg_temp.post(1)).content_version, (SELECT count(*) FROM cms_revisions WHERE content_id = pg_temp.id(1)) AS versions;
UPDATE cms_content SET draft_saved_at = now() WHERE id = pg_temp.id(1);
INSERT INTO r (v) SELECT pg_temp.discard(1);
SELECT is((SELECT v->'kept_revision_id' FROM r ORDER BY n DESC LIMIT 1), 'null'::jsonb, 'a draft that was typed back to what is live leaves nothing to keep');
SELECT results_eq(
  $$SELECT (pg_temp.post(1)).content_version, (SELECT count(*) FROM cms_revisions WHERE content_id = pg_temp.id(1))$$,
  'SELECT * FROM same', 'no new version of the text, none in the history');
SELECT is(pg_temp.unpublished(1), false, 'but it no longer says there are changes');

-- Saved as a version right before: kept once.
SELECT cms_save_draft(pg_temp.id(1), NULL, NULL, '{"title": "Saved version"}', p_revision => 'manual');
INSERT INTO r (v) SELECT pg_temp.discard(1);
SELECT results_eq(
  $$SELECT kind, snapshot->>'title' FROM cms_revisions WHERE id = (SELECT (v->>'kept_revision_id')::uuid FROM r ORDER BY n DESC LIMIT 1)$$,
  $$VALUES ('manual', 'Saved version')$$, 'a draft that was just saved as a version is that version');

-- The newest publish counts, and a merged tag ---------------------------------------------
SELECT cms_save_draft(pg_temp.id(1), NULL, NULL, '{"title": "Second publish"}');
SELECT pg_temp.publish(1);
SELECT pg_temp.edit_all();
SELECT cms_merge_tags('d1780000-0000-4000-8000-000000000001', 'd1780000-0000-4000-8000-000000000002');
INSERT INTO r (v) SELECT pg_temp.discard(1);
SELECT is((pg_temp.post(1)).title, 'Second publish', 'it goes back to the last publish, not to an older one');
SELECT results_eq('SELECT tag_id FROM cms_content_tags WHERE content_id = pg_temp.id(1)',
  $$VALUES ('d1780000-0000-4000-8000-000000000002'::uuid)$$, 'a tag that was merged since is the one on the site');
SELECT is((SELECT v->'left_out' FROM r ORDER BY n DESC LIMIT 1), '{}'::jsonb, 'and isn''t reported as deleted');

-- Deleted since the publish ------------------------------------------------------------------
SELECT cms_save_draft(pg_temp.id(4), NULL, NULL, '{"title": "Live", "excerpt": "x", "cover_asset_id": "fa780000-0000-4000-8000-000000000001",
  "body": {"type": "doc", "content": [{"type": "image", "attrs": {"assetId": "fa780000-0000-4000-8000-000000000002"}}]}}',
  NULL, '{b1780000-0000-4000-8000-000000000001}', NULL, '{d1780000-0000-4000-8000-000000000003}');
SELECT pg_temp.publish(4);
SELECT cms_save_draft(pg_temp.id(4), NULL, NULL, '{"title": "Edited", "body": {"type": "doc", "content": []}}', NULL, NULL, NULL, '{}');
SELECT throws_like($$DELETE FROM cms_assets WHERE id = 'fa780000-0000-4000-8000-000000000002'$$, 'cms_invalid: this image is still used%',
  'an image that is only on the site can''t be deleted, so it is always there to go back to');
DELETE FROM cms_tags WHERE id = 'd1780000-0000-4000-8000-000000000003';
INSERT INTO r (v) SELECT pg_temp.discard(4);
SELECT is((pg_temp.post(4)).title, 'Live', 'a deleted tag doesn''t hold up the rest');
SELECT is((SELECT v->'left_out'->'tag_ids' FROM r ORDER BY n DESC LIMIT 1), '["d1780000-0000-4000-8000-000000000003"]'::jsonb, 'it is reported');
SELECT is(pg_temp.unpublished(4), true, 'the draft still differs from the site, and says so');

-- Not on the site -----------------------------------------------------------------------------
SELECT cms_save_draft(pg_temp.id(2), NULL, NULL, '{"title": "My first draft"}');
SELECT throws_ok('SELECT pg_temp.discard(2)', 'P0001', 'cms_invalid: the post isn''t on the site', 'a post that was never published has nothing to go back to');
SELECT is((pg_temp.post(2)).title, 'My first draft', 'its draft stays');
SELECT cms_save_draft(pg_temp.id(4), NULL, NULL, '{"title": "Edited"}');
SELECT cms_unpublish(pg_temp.id(4), NULL, NULL, 'draft');
SELECT throws_ok('SELECT pg_temp.discard(4)', 'P0001', 'cms_invalid: the post isn''t on the site', 'nor has one that was taken off the site');
SELECT is((pg_temp.post(4)).title, 'Edited', 'its draft stays too');

-- Refusals ---------------------------------------------------------------------------------------
SELECT cms_save_draft(pg_temp.id(1), NULL, NULL, '{"title": "Edited again"}');
SELECT throws_ok($$SELECT cms_discard_changes(pg_temp.id(1), NULL, (pg_temp.post(1)).lock_version - 1)$$, 'P0001', 'cms_conflict', 'a post that changed since is refused');
SELECT throws_like($$SELECT cms_discard_changes(pg_temp.id(1), NULL, NULL)$$, 'cms_invalid: a lock version%', 'and so is a call that doesn''t say what it saw');
SELECT is((pg_temp.post(1)).title, 'Edited again', 'both leave the draft alone');
UPDATE cms_content SET deleted_at = now() WHERE id = pg_temp.id(4);
SELECT throws_ok('SELECT pg_temp.discard(4)', 'P0001', 'cms_not_found', 'a post in the trash is gone');
SELECT is(has_function_privilege('authenticated', 'cms_discard_changes(uuid, uuid, integer)', 'execute'), false, 'signed-in users cannot discard');
SELECT is(has_function_privilege('service_role', 'cms_discard_changes(uuid, uuid, integer)', 'execute'), true, 'the server can');

SELECT * FROM finish();
ROLLBACK;
