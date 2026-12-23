-- What else happens to a planned update: a failure, taking the post down, its address, and
-- tags, categories and images that change before it goes live. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(44);

CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (split_part(p, ' ', 1) || '716b00-0000-4000-8000-00000000000' || split_part(p, ' ', 2))::uuid;
$$;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  (pg_temp.u('a1 1'), 'sw716b-alex@test.local', '{"provider":"email"}', '{}'),
  (pg_temp.u('a1 2'), 'sw716b-sam@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES (pg_temp.u('b1 1'), 'planb-author', 'Author');

CREATE FUNCTION pg_temp.post(p int) RETURNS cms_content LANGUAGE sql AS $$ SELECT * FROM cms_content WHERE id = pg_temp.u('e1 ' || p) $$;
CREATE FUNCTION pg_temp.live(p int) RETURNS cms_content_published LANGUAGE sql AS $$
  SELECT * FROM cms_content_published WHERE content_id = pg_temp.u('e1 ' || p);
$$;
CREATE FUNCTION pg_temp.unpublished(p int) RETURNS boolean LANGUAGE sql AS $$
  SELECT (pg_temp.post(p)).draft_saved_at > (pg_temp.live(p)).snapshot_at;
$$;
CREATE FUNCTION pg_temp.write(p int, p_title text, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(pg_temp.u('e1 ' || p), pg_temp.u('a1 1'), NULL, jsonb_build_object('title', p_title) || p_more);
$$;
-- A live post "Live" with an edit "Planned" in its draft.
CREATE FUNCTION pg_temp.make(p int, p_type text DEFAULT 'blog') RETURNS void LANGUAGE sql AS $$
  INSERT INTO cms_content (id, type, title, slug, body_text) VALUES (pg_temp.u('e1 ' || p), p_type, 'Live', 'planb-' || p, 'Live text');
  INSERT INTO cms_content_authors (content_id, author_id) VALUES (pg_temp.u('e1 ' || p), pg_temp.u('b1 1'));
  SELECT cms_publish(pg_temp.u('e1 ' || p), pg_temp.u('a1 1'), NULL);
  -- The test is one transaction: what is live moves back in time instead.
  UPDATE cms_content_published SET snapshot_at = now() - interval '2 hours', content_updated_at = now() - interval '2 hours' WHERE content_id = pg_temp.u('e1 ' || p);
  UPDATE cms_revisions SET created_at = now() - interval '2 hours' WHERE content_id = pg_temp.u('e1 ' || p);
  SELECT pg_temp.write(p, 'Planned');
$$;
CREATE FUNCTION pg_temp.plan_update(p int, p_in interval DEFAULT '1 hour') RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_schedule(pg_temp.u('e1 ' || p), pg_temp.u('a1 1'), (pg_temp.post(p)).lock_version, now() + p_in);
$$;
CREATE FUNCTION pg_temp.make_due(p int) RETURNS void LANGUAGE sql AS $$
  UPDATE cms_content SET publish_at = now() - interval '1 minute' WHERE id = pg_temp.u('e1 ' || p);
$$;
-- What the scheduler does with a post that passes its checks.
CREATE FUNCTION pg_temp.tick(p int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT to_jsonb(f) FROM cms_due_scheduled(20) d, cms_finish_scheduled(d.content_id, d.lock_version, 'passed', '{}', d.revision_id) f
  WHERE d.content_id = pg_temp.u('e1 ' || p);
$$;
CREATE FUNCTION pg_temp.versions(p int) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(kind || ' ' || (snapshot->>'title') ORDER BY created_at) FROM cms_revisions WHERE content_id = pg_temp.u('e1 ' || p);
$$;

CREATE FUNCTION pg_temp.planned(p int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT snapshot FROM cms_revisions WHERE id = (pg_temp.post(p)).planned_revision_id;
$$;
CREATE FUNCTION pg_temp.plan_of(p int) RETURNS text LANGUAGE sql AS $$
  SELECT row(status, publish_at, scheduled_by, planned_revision_id, schedule_error)::text FROM cms_content WHERE id = pg_temp.u('e1 ' || p);
$$;
CREATE FUNCTION pg_temp.finish_update(p int, p_outcome text, p_problems text[] DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT to_jsonb(f) FROM cms_finish_scheduled(pg_temp.u('e1 ' || p), (pg_temp.post(p)).lock_version, p_outcome, p_problems, (pg_temp.post(p)).planned_revision_id) f;
$$;

-- An update that doesn't pass the checks --------------------------------------------
SELECT pg_temp.make(1);
SELECT pg_temp.plan_update(1);
SELECT pg_temp.make_due(1);
CREATE TEMP TABLE live_before AS SELECT to_jsonb(pg_temp.live(1)) AS v;
CREATE TEMP TABLE draft_before AS SELECT cms_content_snapshot(pg_temp.u('e1 1')) AS v;
SELECT is(pg_temp.finish_update(1, 'temporary')->>'retry_at' IS NOT NULL, true, 'a check that couldn''t run is tried again');
SELECT isnt((pg_temp.post(1)).planned_revision_id, NULL, 'the update is still planned');
SELECT is_empty($$SELECT 1 FROM cms_due_scheduled(20) WHERE content_id = pg_temp.u('e1 1')$$, 'and waits for that');
UPDATE cms_schedule_failures SET retry_at = now() WHERE content_id = pg_temp.u('e1 1');
CREATE TEMP TABLE failed AS SELECT pg_temp.finish_update(1, 'not_ready', ARRAY['Pick a cover image.']) AS v;
SELECT is((SELECT row(v->>'ok', v->>'error', v->>'retry_at', v->>'scheduled_by')::text FROM failed),
  row('false', 'not_ready', NULL::text, pg_temp.u('a1 1'))::text, 'an update that doesn''t pass isn''t tried again');
SELECT is(pg_temp.plan_of(1), '(published,,,,not_ready)', 'the post stays live, with a code and without a plan');
SELECT is(to_jsonb(pg_temp.live(1)), (SELECT v FROM live_before), 'as it was');
SELECT is(cms_content_snapshot(pg_temp.u('e1 1')), (SELECT v FROM draft_before), 'the draft too');
SELECT is((SELECT row(code, problems, publish_at)::text FROM cms_schedule_failures WHERE content_id = pg_temp.u('e1 1')),
  row('not_ready'::text, ARRAY['Pick a cover image.'], now() - interval '1 minute')::text, 'what was wrong is kept, with the time it missed');
SELECT is(pg_temp.versions(1), ARRAY['publish Live', 'planned Planned'], 'the version is still in the history');
SELECT pg_temp.plan_update(1);
SELECT is((pg_temp.post(1)).schedule_error, NULL, 'planning again clears the report');

-- The database's own checks look at the version, not at the draft.
DELETE FROM cms_content_authors WHERE content_id = pg_temp.u('e1 1');
SELECT pg_temp.make_due(1);
UPDATE cms_schedule_failures SET retry_at = NULL WHERE content_id = pg_temp.u('e1 1');
SELECT is(pg_temp.tick(1)->>'ok', 'true', 'a draft that lost its author doesn''t stop a version that has one');
SELECT is((pg_temp.live(1)).author_ids, ARRAY[pg_temp.u('b1 1')], 'and the author is on the site');

-- Taking the post down, or updating it by hand -----------------------------------------
SELECT pg_temp.make(2);
SELECT pg_temp.plan_update(2);
SELECT cms_unpublish(pg_temp.u('e1 2'), pg_temp.u('a1 1'), NULL, 'draft');
SELECT is(pg_temp.plan_of(2), '(draft,,,,)', 'unpublishing cancels the update');
SELECT is(pg_temp.versions(2), ARRAY['publish Live', 'planned Planned'], 'its version stays in the history');
SELECT cms_publish(pg_temp.u('e1 2'), NULL, NULL);
SELECT is((pg_temp.post(2)).planned_revision_id, NULL, 'and publishing again doesn''t bring it back');

SELECT pg_temp.make(3);
SELECT pg_temp.plan_update(3);
SELECT cms_unpublish(pg_temp.u('e1 3'), NULL, NULL, 'archived');
SELECT is(pg_temp.plan_of(3), '(archived,,,,)', 'archiving cancels it too');

SELECT pg_temp.make(4);
SELECT pg_temp.plan_update(4);
SELECT cms_trash(pg_temp.u('e1 4'), pg_temp.u('a1 1'), NULL);
SELECT is(pg_temp.plan_of(4), '(draft,,,,)', 'and so does the trash');
SELECT lives_ok($$DELETE FROM cms_content WHERE id = pg_temp.u('e1 4')$$, 'the post can be deleted for good');

SELECT pg_temp.make(5);
SELECT pg_temp.plan_update(5);
SELECT pg_temp.write(5, 'By hand');
SELECT cms_publish(pg_temp.u('e1 5'), pg_temp.u('a1 1'), NULL);
SELECT is(pg_temp.plan_of(5), '(published,,,,)', 'an update by hand takes the place of the planned one');
SELECT is((pg_temp.live(5)).title, 'By hand', 'and is what the site shows');
SELECT is(pg_temp.versions(5) @> ARRAY['planned Planned'], true, 'the planned version is still in the history');
SELECT pg_temp.make(6);
SELECT pg_temp.plan_update(6);
SELECT throws_like($$DELETE FROM cms_revisions WHERE id = (pg_temp.post(6)).planned_revision_id$$, '%violates foreign key constraint%', 'a version that is planned can''t be deleted');

-- A copy of the post.
SELECT cms_duplicate(pg_temp.u('e1 6'), pg_temp.u('a1 1'), 'Copy', 'planb-copy');
SELECT is((SELECT row(status, publish_at, planned_revision_id)::text FROM cms_content WHERE slug = 'planb-copy'), '(draft,,)', 'a copy has no planned update');

-- The address ----------------------------------------------------------------------------
SELECT pg_temp.write(6, 'Moves', '{"slug": "planb-new"}');
SELECT pg_temp.plan_update(6);
SELECT pg_temp.write(6, 'Later', '{"slug": "planb-other"}');
SELECT results_eq($$SELECT content_id, title FROM cms_slug_claims('blog', 'planb-new')$$, $$VALUES (pg_temp.u('e1 6'), 'Moves')$$, 'the planned address is spoken for');
SELECT pg_temp.make(7);
SELECT pg_temp.write(7, 'Wants it', '{"slug": "planb-new"}');
SELECT throws_ok($$SELECT cms_publish(pg_temp.u('e1 7'), NULL, NULL)$$, 'cms_invalid: the slug is already used by "Moves"', 'another post can''t go live there');
SELECT throws_ok($$SELECT pg_temp.plan_update(7)$$, 'cms_invalid: the slug is already used by "Moves"', 'or plan to');
INSERT INTO cms_revisions (id, content_id, kind, snapshot, created_at) VALUES
  (pg_temp.u('f1 7'), pg_temp.u('e1 7'), 'manual', cms_content_snapshot(pg_temp.u('e1 7')), now() - interval '3 hours');
SELECT is(cms_restore_revision(pg_temp.u('e1 7'), NULL, NULL, pg_temp.u('f1 7'), '{slug}')->>'slug_taken_by', 'Moves', 'restoring a version doesn''t take it either');
SELECT pg_temp.make_due(6);
SELECT is(pg_temp.tick(6)#>'{result}' @> '{"before": {"slug": "planb-6"}, "after": {"slug": "planb-new"}}', true, 'it moves when the update goes live');
SELECT is((SELECT content_id FROM cms_slug_redirects WHERE type = 'blog' AND old_slug = 'planb-6'), pg_temp.u('e1 6'), 'and the old address redirects');
SELECT is((pg_temp.post(6)).slug, 'planb-other', 'the draft keeps the address it was given later');

-- Someone who got there first all the same.
SELECT pg_temp.make(8);
SELECT pg_temp.write(8, 'Late', '{"slug": "planb-taken"}');
SELECT pg_temp.plan_update(8);
INSERT INTO cms_content (id, type, title, slug, status) VALUES (pg_temp.u('e1 9'), 'blog', 'First', 'planb-taken', 'published');
INSERT INTO cms_content_published (content_id, type, slug, title, body, word_count, reading_time_minutes, noindex, is_featured, comments_enabled, first_published_at, content_updated_at)
VALUES (pg_temp.u('e1 9'), 'blog', 'planb-taken', 'First', '{"type":"doc","content":[]}', 1, 1, false, false, true, now(), now());
SELECT pg_temp.make_due(8);
SELECT is(pg_temp.tick(8)->>'error', 'slug_taken', 'then the update fails');
SELECT is((pg_temp.live(8)).slug, 'planb-8', 'and the post stays where it was');

-- Tags and categories ------------------------------------------------------------------------
INSERT INTO cms_tags (id, slug, name) SELECT pg_temp.u('d1 ' || n), 'planb-tag-' || n, 'Tag ' || n FROM generate_series(1, 4) n;
INSERT INTO cms_categories (id, slug, name) SELECT pg_temp.u('c1 ' || n), 'planb-cat-' || n, 'Category ' || n FROM generate_series(1, 2) n;
UPDATE cms_content SET slug = 'planb-ten' WHERE id = pg_temp.u('e1 9');
CREATE FUNCTION pg_temp.write_all() RETURNS void LANGUAGE sql AS $$
  SELECT cms_save_draft(pg_temp.u('e1 2'), pg_temp.u('a1 1'), NULL,
    jsonb_build_object('title', 'With everything', 'primary_category_id', pg_temp.u('c1 1')), NULL, NULL,
    ARRAY[pg_temp.u('c1 1'), pg_temp.u('c1 2')], ARRAY[pg_temp.u('d1 1'), pg_temp.u('d1 2')], ARRAY[pg_temp.u('e1 3'), pg_temp.u('e1 9')]);
$$;
SELECT pg_temp.write_all();
SELECT pg_temp.plan_update(2);
-- Only the planned version still has them.
SELECT cms_save_draft(pg_temp.u('e1 2'), NULL, NULL, '{"title": "Without"}', NULL, NULL, '{}', '{}', '{}');
SELECT cms_merge_tags(pg_temp.u('d1 1'), pg_temp.u('d1 3'));
SELECT is(pg_temp.planned(2)->'tag_ids', to_jsonb(ARRAY[pg_temp.u('d1 2'), pg_temp.u('d1 3')]), 'a tag that is merged is replaced in the planned version');
SELECT is((SELECT count(*)::int FROM cms_revisions WHERE content_id = pg_temp.u('e1 2') AND kind = 'publish' AND snapshot->'tag_ids' <> '[]'), 0, 'versions that aren''t planned are left alone');
SELECT cms_delete_tag(pg_temp.u('d1 2'), '{}');
SELECT cms_delete_category(pg_temp.u('c1 1'), '{}');
DELETE FROM cms_content_published WHERE content_id = pg_temp.u('e1 9');
DELETE FROM cms_content WHERE id = pg_temp.u('e1 9');
SELECT pg_temp.make_due(2);
SELECT is(pg_temp.tick(2)->>'ok', 'true', 'a deleted tag, category or related post doesn''t stop the update');
SELECT is((pg_temp.live(2)).tag_ids, ARRAY[pg_temp.u('d1 3')], 'the tag is left out');
SELECT is((pg_temp.live(2)).category_ids, ARRAY[pg_temp.u('c1 2')], 'the category too');
SELECT is((pg_temp.live(2)).primary_category_id, pg_temp.u('c1 2'), 'and the next one takes over as the main one');
SELECT is((pg_temp.live(2)).related_ids, ARRAY[pg_temp.u('e1 3')], 'and so is the post');

-- Images -----------------------------------------------------------------------------------------
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  (pg_temp.u('fa 1'), 'cms/pgtap/planned.png', 'image/png', 100, 16, 9, 'x', 'ready');
SELECT cms_save_draft(pg_temp.u('e1 5'), NULL, NULL, jsonb_build_object('title', 'New cover', 'cover_asset_id', pg_temp.u('fa 1')));
SELECT pg_temp.plan_update(5);
SELECT cms_save_draft(pg_temp.u('e1 5'), NULL, NULL, '{"cover_asset_id": null}');
SELECT is((SELECT places FROM cms_asset_usage(ARRAY[pg_temp.u('fa 1')])), ARRAY['planned'], 'an image that only the planned version has is in use');
SELECT throws_ok($$SELECT cms_delete_asset_from_versions(pg_temp.u('fa 1'))$$, 'cms_invalid: this image is still used', 'and can''t be deleted');
SELECT cms_unschedule(pg_temp.u('e1 5'), NULL, NULL);
SELECT is(cms_delete_asset_from_versions(pg_temp.u('fa 1')), 'cms/pgtap/planned.png', 'until the update is cancelled');

-- The list of posts --------------------------------------------------------------------------------
SELECT cms_save_draft(pg_temp.u('e1 7'), NULL, NULL, '{"title": "Listed", "slug": "planb-7"}');
SELECT pg_temp.plan_update(7);
SELECT is((SELECT array_agg(id) FROM cms_search_content('', NULL, 'scheduled') WHERE id = pg_temp.u('e1 7')), ARRAY[pg_temp.u('e1 7')], 'the Scheduled filter finds a planned update');
SELECT is((SELECT array_agg(id) FROM cms_search_content('', NULL, 'published') WHERE id = pg_temp.u('e1 7')), ARRAY[pg_temp.u('e1 7')], 'and so does Published');

SELECT * FROM finish();
ROLLBACK;
