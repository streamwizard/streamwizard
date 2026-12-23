-- The id of a post in the links to it: getting one isn't an edit. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

CREATE FUNCTION pg_temp.target(n int) RETURNS text LANGUAGE sql AS $$
  SELECT 'a7230000-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;
-- A paragraph with a link in it, with the id of a post or without.
CREATE FUNCTION pg_temp.para(p_href text, p_post text DEFAULT NULL, p_text text DEFAULT 'this') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object(
    'type', 'text', 'text', p_text, 'marks', jsonb_build_array(jsonb_build_object(
      'type', 'link', 'attrs', jsonb_strip_nulls(jsonb_build_object('href', p_href, 'postId', p_post)))))))
$$;
CREATE FUNCTION pg_temp.doc(VARIADIC blocks jsonb[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', to_jsonb(blocks))
$$;

-- Comparing two versions --------------------------------------------------------
SELECT ok(cms_same_version(pg_temp.doc(pg_temp.para('/blog/a')), pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1)))), 'a new id is no change');
SELECT ok(cms_same_version(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1))), pg_temp.doc(pg_temp.para('/blog/a'))), 'one that went is not either');
SELECT ok(cms_same_version(
  pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1)), pg_temp.para('/blog/b')),
  pg_temp.doc(pg_temp.para('/blog/a'), pg_temp.para('/blog/b', pg_temp.target(2)))), 'each side can have ids the other lacks');
SELECT ok(NOT cms_same_version(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1))), pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(2)))), 'another post is a change');
SELECT ok(NOT cms_same_version(
  pg_temp.doc(pg_temp.para('/blog/x'), pg_temp.para('/blog/a', pg_temp.target(1))),
  pg_temp.doc(pg_temp.para('/blog/x', pg_temp.target(3)), pg_temp.para('/blog/a', pg_temp.target(2)))), 'also behind a link that only got its id');
SELECT ok(NOT cms_same_version(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1))), pg_temp.doc(pg_temp.para('/blog/b', pg_temp.target(1)))), 'another address is a change');
SELECT ok(NOT cms_same_version(pg_temp.doc(pg_temp.para('/blog/a')), pg_temp.doc(pg_temp.para('/blog/a', p_text => 'that'))), 'other words are a change');
SELECT ok(NOT cms_same_version(
  pg_temp.doc(pg_temp.para('/blog/a', p_text => 'x')),
  pg_temp.doc(pg_temp.para('/blog/a', p_text => 'x", "postId": "' || pg_temp.target(1)))), 'words that look like an id are words');
SELECT ok(cms_same_version(NULL, NULL), 'nothing is nothing');
SELECT ok(NOT cms_same_version(NULL, '{}'), 'nothing is not something');

-- Saving ------------------------------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a7230000-0000-4000-8000-0000000000a1', 'sw723-sam@test.local', '{"provider":"twitch"}', '{"provider_id":"9723001001","nickname":"sw723_sam"}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b7230000-0000-4000-8000-000000000001', 'link-writer', 'Writer');
INSERT INTO cms_content (id, type, title, slug) VALUES ('e7230000-0000-4000-8000-000000000001', 'guide', '', 'links');
INSERT INTO cms_content_authors (content_id, author_id) VALUES ('e7230000-0000-4000-8000-000000000001', 'b7230000-0000-4000-8000-000000000001');

CREATE FUNCTION pg_temp.save(p_body jsonb, p_section jsonb, p_revision text DEFAULT 'autosave') RETURNS int LANGUAGE sql AS $$
  SELECT (cms_save_draft('e7230000-0000-4000-8000-000000000001', 'a7230000-0000-4000-8000-0000000000a1', NULL,
    jsonb_build_object('title', 'Links', 'body', p_body),
    jsonb_build_array(jsonb_build_object('id', 'f7230000-0000-4000-8000-000000000001', 'title', 'Step', 'anchor', 'step', 'body', p_section)),
    p_revision => p_revision)->>'content_version')::int
$$;
CREATE FUNCTION pg_temp.post() RETURNS cms_content LANGUAGE sql AS $$
  SELECT c FROM cms_content c WHERE id = 'e7230000-0000-4000-8000-000000000001'
$$;
CREATE FUNCTION pg_temp.history() RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM cms_revisions WHERE content_id = 'e7230000-0000-4000-8000-000000000001'
$$;

SELECT pg_temp.save(pg_temp.doc(pg_temp.para('/blog/a')), pg_temp.doc(pg_temp.para('/blog/b')));
-- The test runs in one transaction, so the save has to move back instead.
UPDATE cms_content SET draft_saved_at = now() - interval '1 day' WHERE slug = 'links';
SELECT cms_publish('e7230000-0000-4000-8000-000000000001', NULL, NULL, false);
CREATE TEMP TABLE before AS SELECT (pg_temp.post()).*, pg_temp.history() AS history;

SELECT is(pg_temp.save(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1))), pg_temp.doc(pg_temp.para('/blog/b', pg_temp.target(2)))),
  (SELECT content_version FROM before), 'a save that only fills in ids is no new version of the text');
SELECT is((pg_temp.post()).body, pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1))), 'the ids are stored');
SELECT is((SELECT body FROM cms_guide_sections WHERE id = 'f7230000-0000-4000-8000-000000000001'), pg_temp.doc(pg_temp.para('/blog/b', pg_temp.target(2))), 'in the sections too');
SELECT is((pg_temp.post()).draft_saved_at, (SELECT draft_saved_at FROM before), 'and there are no unpublished changes');
SELECT is(pg_temp.history(), (SELECT history FROM before), 'and no line in the history');

SELECT is(pg_temp.save(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(1)), pg_temp.para('/blog/c')), pg_temp.doc(pg_temp.para('/blog/b', pg_temp.target(2)))),
  (SELECT content_version + 1 FROM before), 'an edit is');
SELECT is(pg_temp.history(), (SELECT history FROM before), 'the history holds what it replaced already: the version that went live');
SELECT is(pg_temp.save(pg_temp.doc(pg_temp.para('/blog/a', pg_temp.target(9)), pg_temp.para('/blog/c')), pg_temp.doc(pg_temp.para('/blog/b', pg_temp.target(2)))),
  (SELECT content_version + 2 FROM before), 'so is a link that goes to another post at the same address');

-- A planned update ----------------------------------------------------------------
SELECT pg_temp.save(pg_temp.doc(pg_temp.para('/blog/new')), pg_temp.doc(pg_temp.para('/blog/b')));
UPDATE cms_content SET draft_saved_at = now() + interval '1 second' WHERE slug = 'links';
SELECT cms_schedule('e7230000-0000-4000-8000-000000000001', NULL, NULL, now() + interval '1 hour');
CREATE TEMP TABLE planned AS SELECT (pg_temp.post()).planned_revision_id AS id, pg_temp.history() AS history;
SELECT pg_temp.save(pg_temp.doc(pg_temp.para('/blog/new', pg_temp.target(3))), pg_temp.doc(pg_temp.para('/blog/b')));
SELECT cms_schedule('e7230000-0000-4000-8000-000000000001', NULL, NULL, now() + interval '2 hours');
SELECT is((pg_temp.post()).planned_revision_id, (SELECT id FROM planned), 'planning it again uses the same version');
SELECT is((SELECT snapshot->'body' FROM cms_revisions WHERE id = (SELECT id FROM planned)), pg_temp.doc(pg_temp.para('/blog/new', pg_temp.target(3))), 'with the ids the draft has now');

-- Both sides of a conflict ----------------------------------------------------------
CREATE FUNCTION pg_temp.keep(p_body jsonb) RETURNS void LANGUAGE sql AS $$
  SELECT cms_keep_both('e7230000-0000-4000-8000-000000000001', NULL, NULL, jsonb_build_object('body', p_body))
$$;
-- How often each side is in the history as one.
CREATE FUNCTION pg_temp.kept() RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(snapshot #>> '{body,content,0,content,0,marks,0,attrs,href}' ORDER BY created_at)
  FROM cms_revisions WHERE kind = 'conflict' AND content_id = 'e7230000-0000-4000-8000-000000000001'
$$;
SELECT pg_temp.keep(pg_temp.doc(pg_temp.para('/blog/mine')));
SELECT is(pg_temp.kept(), '{/blog/mine}', 'my side is kept, the draft is the planned version');
SELECT pg_temp.keep(pg_temp.doc(pg_temp.para('/blog/mine', pg_temp.target(4))));
SELECT pg_temp.keep(pg_temp.doc(pg_temp.para('/blog/new')));
SELECT is(pg_temp.kept(), '{/blog/mine,/blog/new}', 'neither is kept twice for an id');

-- Who may call it -----------------------------------------------------------------
SELECT ok(has_function_privilege('service_role', 'public.cms_same_version(jsonb, jsonb)', 'EXECUTE'), 'the service role can compare versions');
SELECT ok(NOT has_function_privilege('anon', 'public.cms_same_version(jsonb, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.cms_same_version(jsonb, jsonb)', 'EXECUTE'), 'nobody else can');

SELECT * FROM finish();
ROLLBACK;
