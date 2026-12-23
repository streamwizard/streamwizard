-- A planned update to a live post: planning, moving, cancelling, and going live. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(62);

CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (split_part(p, ' ', 1) || '716000-0000-4000-8000-00000000000' || split_part(p, ' ', 2))::uuid;
$$;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  (pg_temp.u('a1 1'), 'sw716-alex@test.local', '{"provider":"email"}', '{}'),
  (pg_temp.u('a1 2'), 'sw716-sam@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES (pg_temp.u('b1 1'), 'plan-author', 'Author');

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
  INSERT INTO cms_content (id, type, title, slug, body_text) VALUES (pg_temp.u('e1 ' || p), p_type, 'Live', 'plan-' || p, 'Live text');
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

-- Planning ----------------------------------------------------------------------
SELECT pg_temp.make(1);
CREATE TEMP TABLE live_before AS SELECT to_jsonb(pg_temp.live(1)) AS v;
CREATE TEMP TABLE planned AS SELECT pg_temp.plan_update(1) AS v;
SELECT is((pg_temp.post(1)).status, 'published', 'the post stays live');
SELECT is((pg_temp.post(1)).publish_at, now() + interval '1 hour', 'with a time');
SELECT is((pg_temp.post(1)).planned_revision_id, (SELECT (v->>'revision_id')::uuid FROM planned), 'and the version that is planned');
SELECT is((pg_temp.post(1)).lock_version, (SELECT (v->>'lock_version')::int FROM planned), 'a stale tab notices: the lock version moved');
SELECT is((pg_temp.post(1)).content_version, 1, 'an open editor can keep saving: the text is the same');
SELECT is(pg_temp.versions(1), ARRAY['publish Live', 'planned Planned'], 'the version is in the history');
SELECT is(to_jsonb(pg_temp.live(1)), (SELECT v FROM live_before), 'nothing on the site changed');
SELECT is_empty('SELECT 1 FROM cms_due_scheduled(20) WHERE content_id = pg_temp.u(''e1 1'')', 'it isn''t due before its time');
SELECT is_empty(
  $$SELECT * FROM cms_finish_scheduled(pg_temp.u('e1 1'), (pg_temp.post(1)).lock_version, 'passed', '{}', (pg_temp.post(1)).planned_revision_id)$$,
  'and can''t be put live before it');
SELECT throws_ok($$SELECT cms_schedule(pg_temp.u('e1 1'), NULL, 0, now() + interval '1 hour')$$, 'cms_conflict', 'planning checks the version of the post');
SELECT throws_ok($$SELECT cms_schedule(pg_temp.u('e1 1'), NULL, NULL, now())$$, 'cms_invalid: the publish time has to be in the future', 'and the time');

-- Editing after planning --------------------------------------------------------
SELECT pg_temp.write(1, 'Later edit');
SELECT is((SELECT snapshot->>'title' FROM cms_revisions WHERE id = (pg_temp.post(1)).planned_revision_id), 'Planned', 'a later edit stays out of the version');
SELECT is((pg_temp.post(1)).publish_at, now() + interval '1 hour', 'and doesn''t move the time');

-- Another time, same version.
SELECT cms_move_planned_update(pg_temp.u('e1 1'), pg_temp.u('a1 2'), (pg_temp.post(1)).lock_version, now() + interval '3 hours');
SELECT is((pg_temp.post(1)).publish_at, now() + interval '3 hours', 'it can move to another time');
SELECT is((pg_temp.post(1)).planned_revision_id, (SELECT (v->>'revision_id')::uuid FROM planned), 'the version stays the same');
SELECT is((pg_temp.post(1)).scheduled_by, pg_temp.u('a1 2'), 'it goes live for whoever picked the time');
SELECT throws_ok($$SELECT cms_move_planned_update(pg_temp.u('e1 1'), NULL, 0, now() + interval '1 hour')$$, 'cms_conflict', 'moving checks the version of the post');
SELECT throws_ok($$SELECT cms_move_planned_update(pg_temp.u('e1 1'), NULL, NULL, now())$$, 'cms_invalid: the publish time has to be in the future', 'and the time');

-- Planning again takes the draft as it is now.
SELECT pg_temp.plan_update(1);
SELECT is((SELECT snapshot->>'title' FROM cms_revisions WHERE id = (pg_temp.post(1)).planned_revision_id), 'Later edit', 'planning again takes the newer draft');
SELECT is(pg_temp.versions(1), ARRAY['publish Live', 'planned Planned', 'planned Later edit'], 'the first version stays in the history');
SELECT pg_temp.plan_update(1, '2 hours');
SELECT is(cardinality(pg_temp.versions(1)), 3, 'the same draft planned again isn''t stored twice');

-- Cancelling.
SELECT cms_unschedule(pg_temp.u('e1 1'), pg_temp.u('a1 1'), (pg_temp.post(1)).lock_version);
SELECT is(
  (SELECT row(status, publish_at, scheduled_by, planned_revision_id, title)::text FROM cms_content WHERE id = pg_temp.u('e1 1')),
  '(published,,,,"Later edit")', 'cancelling leaves the post live and the draft alone');
SELECT is(cardinality(pg_temp.versions(1)), 3, 'and the version in the history');
SELECT throws_ok($$SELECT cms_unschedule(pg_temp.u('e1 1'), NULL, NULL)$$, 'cms_invalid: a published post isn''t scheduled', 'there is nothing to cancel twice');
SELECT throws_ok($$SELECT cms_move_planned_update(pg_temp.u('e1 1'), NULL, NULL, now() + interval '1 hour')$$, 'cms_invalid: this post has no planned update', 'or to move');

-- Going live, with nothing newer in the draft --------------------------------------
SELECT pg_temp.make(2);
UPDATE cms_content SET review_state = 'approved', reviewed_at = now(), reviewed_by = pg_temp.u('a1 2') WHERE id = pg_temp.u('e1 2');
SELECT pg_temp.plan_update(2);
SELECT pg_temp.make_due(2);
SELECT is(
  (SELECT row(d.lock_version, d.revision_id)::text FROM cms_due_scheduled(20) d WHERE d.content_id = pg_temp.u('e1 2')),
  row((pg_temp.post(2)).lock_version, (pg_temp.post(2)).planned_revision_id)::text, 'at its time it is due, with its version');
SELECT is_empty(
  $$SELECT * FROM cms_finish_scheduled(pg_temp.u('e1 2'), (pg_temp.post(2)).lock_version, 'passed')$$,
  'a scheduler that doesn''t name the version it checked does nothing');
SELECT is_empty(
  $$SELECT * FROM cms_finish_scheduled(pg_temp.u('e1 2'), (pg_temp.post(2)).lock_version, 'passed', '{}', pg_temp.u('ff 1'))$$,
  'nor does one that checked another version');
CREATE TEMP TABLE due_twice AS SELECT * FROM cms_due_scheduled(20) WHERE content_id = pg_temp.u('e1 2');
CREATE TEMP TABLE went_live AS SELECT pg_temp.tick(2) AS v;
SELECT is((SELECT v->>'ok' FROM went_live), 'true', 'it goes live');
SELECT is((SELECT v#>>'{result,first_publish}' FROM went_live), 'false', 'as an update');
SELECT is((pg_temp.live(2)).title, 'Planned', 'the site shows the planned version');
SELECT is((pg_temp.live(2)).content_updated_at, now(), 'updated when it went live');
SELECT is((pg_temp.live(2)).first_published_at, (pg_temp.post(2)).first_published_at, 'and first published when it was');
SELECT is(
  (SELECT row(status, publish_at, scheduled_by, planned_revision_id, schedule_error)::text FROM cms_content WHERE id = pg_temp.u('e1 2')),
  '(published,,,,)', 'the plan is done');
SELECT is(pg_temp.unpublished(2), false, 'the draft has no unpublished changes');
SELECT is((pg_temp.post(2)).review_state, 'none', 'its review ended');
SELECT is((pg_temp.post(2)).content_version, 1, 'an editor that is open can keep saving');
SELECT is(pg_temp.versions(2), ARRAY['publish Live', 'publish Planned'], 'the version is a published one now, not a second copy');
SELECT is(
  (SELECT after->>'id' FROM cms_revalidate_queue WHERE id = (SELECT (v#>>'{result,refresh_id}')::bigint FROM went_live)),
  pg_temp.u('e1 2')::text, 'and the site is asked to refresh');
SELECT is_empty($$SELECT f.* FROM due_twice d, cms_finish_scheduled(d.content_id, d.lock_version, 'passed', '{}', d.revision_id) f$$, 'a second scheduler with the same update does nothing');

-- Going live, with newer edits in the draft ------------------------------------------
SELECT pg_temp.make(3);
SELECT pg_temp.plan_update(3);
SELECT pg_temp.write(3, 'Newer edit');
UPDATE cms_content SET review_state = 'requested' WHERE id = pg_temp.u('e1 3');
SELECT pg_temp.make_due(3);
CREATE TEMP TABLE due_before_typing AS SELECT * FROM cms_due_scheduled(20) WHERE content_id = pg_temp.u('e1 3');
SELECT pg_temp.write(3, 'Newer still');
SELECT is(
  (SELECT f.ok FROM due_before_typing d, cms_finish_scheduled(d.content_id, d.lock_version, 'passed', '{}', d.revision_id) f),
  true, 'an admin who keeps typing doesn''t hold it up');
SELECT is((pg_temp.live(3)).title, 'Planned', 'the site shows the planned version');
SELECT is((pg_temp.post(3)).title, 'Newer still', 'the draft keeps the newer edits');
SELECT is(pg_temp.unpublished(3), true, 'which are unpublished changes');
SELECT is((pg_temp.post(3)).review_state, 'requested', 'and are still waiting for their review');
SELECT cms_discard_changes(pg_temp.u('e1 3'), pg_temp.u('a1 1'), (pg_temp.post(3)).lock_version);
SELECT is((pg_temp.post(3)).title, 'Planned', 'discarding them goes back to the update that went live');
SELECT is(pg_temp.unpublished(3), false, 'and then there are none');

-- Changes discarded while an update is planned -----------------------------------------
SELECT pg_temp.make(4);
SELECT pg_temp.plan_update(4);
SELECT cms_discard_changes(pg_temp.u('e1 4'), pg_temp.u('a1 1'), (pg_temp.post(4)).lock_version);
SELECT is((pg_temp.post(4)).title, 'Live', 'discarding goes back to what is live');
SELECT isnt((pg_temp.post(4)).planned_revision_id, NULL, 'the update stays planned');
SELECT throws_ok($$SELECT pg_temp.plan_update(4)$$, 'cms_invalid: there are no changes to schedule', 'a draft without changes can''t be planned');
SELECT pg_temp.make_due(4);
SELECT is(pg_temp.tick(4)->>'ok', 'true', 'it goes live');
SELECT is((pg_temp.post(4)).title, 'Planned', 'and the draft follows, so the next update doesn''t undo it');
SELECT is(pg_temp.unpublished(4), false, 'without unpublished changes');

-- A guide, edited away and back: the same text isn't a change ----------------------------
SELECT pg_temp.make(5, 'guide');
SELECT cms_save_draft(pg_temp.u('e1 5'), NULL, NULL, '{}', '[{"id": "f1716000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body_text": "First"}]');
SELECT pg_temp.plan_update(5);
SELECT cms_save_draft(pg_temp.u('e1 5'), NULL, NULL, '{}', '[]');
SELECT cms_save_draft(pg_temp.u('e1 5'), NULL, NULL, '{}', '[{"id": "f1716000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body_text": "First"}]');
SELECT pg_temp.make_due(5);
SELECT is(pg_temp.tick(5)->>'ok', 'true', 'a guide goes live');
SELECT is((pg_temp.live(5)).sections, '[{"id": "f1716000-0000-4000-8000-000000000001", "title": "One", "anchor": "one", "body": {"type": "doc", "content": []}}]', 'with its sections');
SELECT is((pg_temp.live(5)).body_text, E'Live text\nOne\nFirst', 'and their text for the search');
SELECT is(pg_temp.unpublished(5), false, 'a draft that says the same has no unpublished changes');

-- Order: first publishes before updates of the same moment -------------------------------
SELECT pg_temp.make(6);
SELECT pg_temp.plan_update(6);
INSERT INTO cms_content (id, type, title, slug, status, publish_at) VALUES (pg_temp.u('e1 9'), 'blog', 'New', 'plan-new', 'scheduled', now() - interval '1 minute');
SELECT pg_temp.make_due(6);
SELECT is((SELECT array_agg(content_id) FROM cms_due_scheduled(20) WHERE content_id IN (pg_temp.u('e1 6'), pg_temp.u('e1 9'))),
  ARRAY[pg_temp.u('e1 9'), pg_temp.u('e1 6')], 'a new post goes before the update that may link to it');

-- Access -----------------------------------------------------------------------------------
SELECT is(has_function_privilege('authenticated', 'cms_move_planned_update(uuid, uuid, integer, timestamptz)', 'EXECUTE'), false, 'signed-in users can''t move an update');
SELECT is(has_function_privilege('authenticated', 'cms_finish_scheduled(uuid, integer, text, text[], uuid)', 'EXECUTE'), false, 'or put one live');
SELECT is(has_function_privilege('authenticated', 'cms_put_live(cms_content, uuid, jsonb, timestamptz, boolean)', 'EXECUTE'), false, 'or any other version');
SELECT is(has_function_privilege('service_role', 'cms_move_planned_update(uuid, uuid, integer, timestamptz)', 'EXECUTE'), true, 'the admin app can');

SELECT * FROM finish();
ROLLBACK;
