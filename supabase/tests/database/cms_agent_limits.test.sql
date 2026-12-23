-- AI agents in the CMS: what their database role reads and adds, how large a
-- draft or a proposal can be, how many can wait and how many keys an admin has.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(79);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('f6884000-0000-4000-8000-000000000001', 'owner@example.test', '{"provider":"email"}', '{}'),
  ('f6884000-0000-4000-8000-000000000002', 'other@example.test', '{"provider":"email"}', '{}'),
  ('f6884000-0000-4000-8000-000000000003', 'streamer@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES
  ('f6884000-0000-4000-8000-000000000001', 'admin'), ('f6884000-0000-4000-8000-000000000002', 'admin');
CREATE TEMP TABLE key AS SELECT id FROM public.cms_create_agent_key(
  'f6884000-0000-4000-8000-000000000001', 'Claude', '0000000000e1', sha256('e1'), 30);
CREATE TEMP TABLE other AS SELECT id FROM public.cms_create_agent_key(
  'f6884000-0000-4000-8000-000000000002', 'Other', '0000000000e2', sha256('e2'), 30);
GRANT ALL ON key, other TO service_role, cms_agent;

-- Posts from before: one on the site with everything a post can have, a draft
-- and one in the trash. And a draft a person made just now.
INSERT INTO public.cms_authors (id, slug, name) VALUES ('b6884000-0000-4000-8000-000000000001', 'limits-author', 'Author');
INSERT INTO public.cms_categories (id, slug, name) VALUES ('c6884000-0000-4000-8000-000000000001', 'limits-topic', 'Topic');
INSERT INTO public.cms_tags (id, slug, name) VALUES ('d6884000-0000-4000-8000-000000000001', 'limits-tag', 'Tag');
INSERT INTO public.cms_content (id, type, title, slug, status, first_published_at, created_at, deleted_at) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 'guide', 'Live', 'limits-live', 'published', now(), now() - interval '1 day', NULL),
  ('f6884000-0000-4000-8000-0000000000a2', 'blog', 'Older draft', 'limits-older', 'draft', NULL, now() - interval '1 day', NULL),
  ('f6884000-0000-4000-8000-0000000000a3', 'blog', 'Trashed', 'limits-trashed', 'draft', NULL, now() - interval '1 day', now());
INSERT INTO public.cms_content (id, type, title, slug) VALUES
  ('f6884000-0000-4000-8000-0000000000a4', 'guide', 'By a person', 'limits-person');
INSERT INTO public.cms_guide_sections (content_id, position, title, anchor) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 0, 'One', 'one');
INSERT INTO public.cms_content_authors (content_id, author_id, position) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 'b6884000-0000-4000-8000-000000000001', 0);
INSERT INTO public.cms_content_categories (content_id, category_id) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 'c6884000-0000-4000-8000-000000000001');
INSERT INTO public.cms_content_tags (content_id, tag_id) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 'd6884000-0000-4000-8000-000000000001');
INSERT INTO public.cms_related_content (content_id, related_id, position) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', 'f6884000-0000-4000-8000-0000000000a2', 0);
INSERT INTO public.cms_proposals (content_id, agent_key_id, agent_name, base_version, base, proposed) VALUES
  ('f6884000-0000-4000-8000-0000000000a1', (SELECT id FROM other), 'Other', 0, '{"title": "Live"}', '{"title": "Private"}');
INSERT INTO public.cms_agent_writes (agent_key_id, written_at) VALUES
  ((SELECT id FROM other), clock_timestamp() - interval '10 minutes'),
  ((SELECT id FROM other), clock_timestamp() - interval '2 hours');

CREATE FUNCTION pg_temp.fields(p_slug text, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('title', 'From an agent', 'slug', p_slug, 'body', '{"type": "doc", "content": []}'::jsonb,
    'body_text', '', 'toc', '[]'::jsonb, 'word_count', 0, 'reading_time_minutes', 1, 'prerequisites', '[]'::jsonb) || p_more;
$$;
CREATE FUNCTION pg_temp.sections(p_count int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('title', 'Section', 'anchor', 's-' || n, 'body', '{"type": "doc", "content": []}'::jsonb,
    'body_text', '')), '[]'::jsonb) FROM generate_series(1, p_count) n;
$$;
CREATE FUNCTION pg_temp.make(p_slug text, p_more jsonb DEFAULT '{}', p_key uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_create_draft(coalesce(p_key, (SELECT id FROM key)), 'blog', pg_temp.fields(p_slug, p_more), '[]');
$$;
CREATE FUNCTION pg_temp.propose(p_content_id uuid, p_base jsonb DEFAULT '{"title": "Live"}', p_proposed jsonb DEFAULT '{"title": "Better"}')
RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_propose((SELECT id FROM key), p_content_id, 0, p_base, p_proposed, NULL);
$$;
CREATE FUNCTION pg_temp.writes() RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.cms_agent_writes WHERE agent_key_id = (SELECT id FROM key);
$$;

-- pgTAP lives in this schema.
GRANT USAGE ON SCHEMA extensions TO cms_agent;

-- What the role reads -----------------------------------------------------------------
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO cms_agent, service_role;
SET LOCAL ROLE cms_agent;
SELECT is(
  (SELECT count(*)::int FROM (SELECT id, user_id, name, created_at, expires_at, revoked_at FROM public.cms_agent_keys) k),
  2, 'the role reads of a key what says whether it works');
SELECT throws_ok('SELECT key_hash FROM public.cms_agent_keys', '42501', NULL, 'not its hash');
SELECT throws_ok('SELECT public_id FROM public.cms_agent_keys', '42501', NULL, 'nor the id it is looked up by');
SELECT results_eq(
  'SELECT slug FROM public.cms_content', $$VALUES ('limits-person')$$,
  'of the posts it reads only what was made in the same transaction');
SELECT is_empty('SELECT id FROM public.cms_guide_sections', 'no sections of a post from before');
SELECT is_empty('SELECT author_id FROM public.cms_content_authors', 'nor who wrote it');
SELECT is_empty('SELECT category_id FROM public.cms_content_categories', 'nor its categories');
SELECT is_empty('SELECT tag_id FROM public.cms_content_tags', 'nor its tags');
SELECT is_empty('SELECT related_id FROM public.cms_related_content', 'nor what it is related to');
SELECT results_eq(
  'SELECT status, count(*)::int FROM public.cms_proposals GROUP BY status', $$VALUES ('open', 1)$$,
  'it can count the proposals that wait');
SELECT throws_ok('SELECT proposed FROM public.cms_proposals', '42501', NULL, 'and cannot read what they say');
SELECT throws_ok('SELECT base FROM public.cms_proposals', '42501', NULL, 'nor the text they were made on');
SELECT is(public.cms_post_version('f6884000-0000-4000-8000-0000000000a1'), 0, 'it can ask for the version of a post');
SELECT is(public.cms_post_version('f6884000-0000-4000-8000-0000000000a3'), NULL, 'which a post in the trash has none of');
SELECT is(public.cms_post_version(gen_random_uuid()), NULL, 'like a post that does not exist');

-- The count of writes --------------------------------------------------------------------
SELECT lives_ok(
  $$INSERT INTO public.cms_agent_writes (agent_key_id, written_at) SELECT id, clock_timestamp() FROM other$$,
  'a write is counted when it happens');
SELECT throws_ok(
  $$INSERT INTO public.cms_agent_writes (agent_key_id, written_at) SELECT id, now() - interval '2 hours' FROM other$$,
  '42501', NULL, 'not at an earlier time');
SELECT throws_ok(
  $$INSERT INTO public.cms_agent_writes (agent_key_id, written_at) SELECT id, now() + interval '1 day' FROM other$$,
  '42501', NULL, 'or a later one');
DELETE FROM public.cms_agent_writes;
SELECT is((SELECT count(*)::int FROM public.cms_agent_writes), 2, 'only counts of more than an hour ago can go');

-- What the role adds ---------------------------------------------------------------------
SELECT lives_ok(
  $$INSERT INTO public.cms_content (type, slug, review_state, created_by, updated_by, draft_saved_by)
    VALUES ('guide', 'limits-own', 'requested', 'f6884000-0000-4000-8000-000000000001',
      'f6884000-0000-4000-8000-000000000001', 'f6884000-0000-4000-8000-000000000001')$$,
  'a draft of someone who has a key is taken');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, review_state, created_by, updated_by, draft_saved_by)
    VALUES ('blog', 'limits-x', 'requested', 'f6884000-0000-4000-8000-000000000003',
      'f6884000-0000-4000-8000-000000000003', 'f6884000-0000-4000-8000-000000000003')$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'one of someone without a key is not');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, review_state, created_by, updated_by, draft_saved_by)
    VALUES ('blog', 'limits-x', 'requested', 'f6884000-0000-4000-8000-000000000001',
      'f6884000-0000-4000-8000-000000000002', 'f6884000-0000-4000-8000-000000000001')$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'nor one that names two people');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, review_state) VALUES ('blog', 'limits-x', 'requested')$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'nor one of nobody');

SELECT lives_ok(
  $$INSERT INTO public.cms_guide_sections (content_id, position, title, anchor)
    SELECT id, 0, 'One', 'one' FROM public.cms_content WHERE slug = 'limits-own'$$,
  'its own new draft takes a section');
SELECT throws_ok(
  $$INSERT INTO public.cms_guide_sections (content_id, position, title, anchor)
    VALUES ('f6884000-0000-4000-8000-0000000000a4', 0, 'Extra', 'extra')$$,
  '42501', NULL, 'a draft a person made in the same transaction does not');

CREATE FUNCTION pg_temp.version(p_kind text, p_by uuid, p_with_key boolean, p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, agent_key_id, agent_name)
  SELECT id, p_kind, '{}', p_by, CASE WHEN p_with_key THEN (SELECT id FROM key) END, p_name
  FROM public.cms_content WHERE slug = 'limits-own';
$$;
SELECT lives_ok(
  $$SELECT pg_temp.version('manual', 'f6884000-0000-4000-8000-000000000001', true, 'Claude')$$,
  'a version with its key, that key''s name and owner is taken');
SELECT throws_ok(
  $$SELECT pg_temp.version('publish', 'f6884000-0000-4000-8000-000000000001', true, 'Claude')$$,
  '42501', NULL, 'not one of another kind');
SELECT throws_ok(
  $$SELECT pg_temp.version('manual', 'f6884000-0000-4000-8000-000000000001', true, 'A person')$$,
  '42501', NULL, 'or under another name');
SELECT throws_ok(
  $$SELECT pg_temp.version('manual', 'f6884000-0000-4000-8000-000000000002', true, 'Claude')$$,
  '42501', NULL, 'or in the name of someone who doesn''t own the key');
SELECT throws_ok(
  $$SELECT pg_temp.version('manual', 'f6884000-0000-4000-8000-000000000001', false, 'Claude')$$,
  '42501', NULL, 'or without a key');
SELECT throws_ok(
  $$INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, agent_key_id, agent_name)
    SELECT 'f6884000-0000-4000-8000-0000000000a4', 'manual', '{}', 'f6884000-0000-4000-8000-000000000001', id, 'Claude' FROM key$$,
  '42501', NULL, 'and the draft of a person gets none');

CREATE FUNCTION pg_temp.proposal(p_base jsonb, p_proposed jsonb, p_by uuid, p_with_key boolean, p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.cms_proposals (content_id, base_version, base, proposed, created_by, agent_key_id, agent_name)
  VALUES ('f6884000-0000-4000-8000-0000000000a1', 0, p_base, p_proposed, p_by, CASE WHEN p_with_key THEN (SELECT id FROM key) END, p_name);
$$;
SELECT lives_ok(
  $$SELECT pg_temp.proposal('{}', '{}', 'f6884000-0000-4000-8000-000000000001', true, 'Claude')$$,
  'a proposal with its key, that key''s name and owner is taken');
SELECT throws_ok(
  $$SELECT pg_temp.proposal('1', '{}', 'f6884000-0000-4000-8000-000000000001', true, 'Claude')$$,
  '42501', NULL, 'not when the text it was made on is no object');
SELECT throws_ok(
  $$SELECT pg_temp.proposal('{}', '["x"]', 'f6884000-0000-4000-8000-000000000001', true, 'Claude')$$,
  '42501', NULL, 'or the text it proposes isn''t');
SELECT throws_ok(
  $$SELECT pg_temp.proposal('{}', '{}', 'f6884000-0000-4000-8000-000000000001', true, 'A person')$$,
  '42501', NULL, 'or under another name');
SELECT throws_ok(
  $$SELECT pg_temp.proposal('{}', '{}', 'f6884000-0000-4000-8000-000000000002', true, 'Claude')$$,
  '42501', NULL, 'or in the name of someone who doesn''t own the key');
SELECT throws_ok(
  $$SELECT pg_temp.proposal('{}', '{}', 'f6884000-0000-4000-8000-000000000001', false, 'Claude')$$,
  '42501', NULL, 'or without a key');
RESET ROLE;
DELETE FROM public.cms_proposals WHERE agent_key_id = (SELECT id FROM key);
DELETE FROM public.cms_content WHERE slug = 'limits-own';

-- The functions still do their work ---------------------------------------------------------
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO cms_agent, service_role;
SET LOCAL ROLE service_role;
CREATE TEMP TABLE guide AS SELECT public.cms_agent_create_draft(
  (SELECT id FROM key), 'guide', pg_temp.fields('limits-guide'), pg_temp.sections(100)) AS id;
RESET ROLE;
SELECT results_eq(
  $$SELECT r.agent_name, r.created_by, r.snapshot->>'slug', jsonb_array_length(r.snapshot->'sections')
    FROM public.cms_revisions r WHERE r.content_id = (SELECT id FROM guide)$$,
  $$VALUES ('Claude', 'f6884000-0000-4000-8000-000000000001'::uuid, 'limits-guide', 100)$$,
  'a guide of 100 sections is added, with its first version');
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a1')$$, 'a change to a post from before is proposed');
SELECT throws_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a3')$$, 'P0001', 'cms_not_found', 'not to one in the trash');
SELECT throws_ok(
  $$SELECT public.cms_agent_propose((SELECT id FROM key), 'f6884000-0000-4000-8000-0000000000a1', 1, '{}', '{}', NULL)$$,
  'P0001', 'cms_conflict', 'or on another version than the post has');
RESET ROLE;
SELECT results_eq(
  $$SELECT agent_name, created_by, proposed->>'title' FROM public.cms_proposals WHERE agent_key_id = (SELECT id FROM key)$$,
  $$VALUES ('Claude', 'f6884000-0000-4000-8000-000000000001'::uuid, 'Better')$$,
  'and stored with the key''s name and owner');

-- How large ------------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.doc(p_bytes int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', repeat('a', p_bytes))));
$$;
CREATE FUNCTION pg_temp.guide(p_slug text, p_section jsonb) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_create_draft((SELECT id FROM key), 'guide', pg_temp.fields(p_slug),
    jsonb_build_array('{"title": "One", "anchor": "one", "body_text": ""}'::jsonb || p_section));
$$;
CREATE TEMP TABLE counted AS SELECT pg_temp.writes() AS n;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO cms_agent, service_role;
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$SELECT pg_temp.make('limits-large', jsonb_build_object('body', pg_temp.doc(3 * 1024 * 1024), 'body_text', repeat('a', 3 * 1024 * 1024)))$$,
  'a draft with 3 MB of text is taken');
SELECT throws_ok(
  $$SELECT pg_temp.make('limits-huge', jsonb_build_object('body', pg_temp.doc(4 * 1024 * 1024)))$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'one with a text of more than 4 MB is not');
SELECT throws_ok(
  $$SELECT pg_temp.make('limits-huge', jsonb_build_object('body_text', repeat('a', 4 * 1024 * 1024 + 1)))$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'nor with a plain copy of that size');
SELECT throws_ok(
  $$SELECT pg_temp.make('limits-huge', jsonb_build_object('toc', jsonb_build_array(repeat('a', 4 * 1024 * 1024))))$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'or a table of contents');
SELECT throws_ok(
  $$SELECT public.cms_agent_create_draft((SELECT id FROM key), 'guide',
      pg_temp.fields('limits-huge', jsonb_build_object('prerequisites', jsonb_build_array(repeat('a', 4 * 1024 * 1024)))), '[]')$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'or a list of what a reader needs');
SELECT throws_ok(
  $$SELECT public.cms_agent_create_draft((SELECT id FROM key), 'guide', pg_temp.fields('limits-long'), pg_temp.sections(101))$$,
  '42501', 'new row violates row-level security policy for table "cms_guide_sections"', 'a draft of 101 sections is not taken');
SELECT lives_ok(
  $$SELECT pg_temp.guide('limits-section', jsonb_build_object('body', pg_temp.doc(3 * 1024 * 1024)))$$,
  'a section with 3 MB of text is taken');
SELECT throws_ok(
  $$SELECT pg_temp.guide('limits-long', jsonb_build_object('body', pg_temp.doc(4 * 1024 * 1024)))$$,
  '42501', 'new row violates row-level security policy for table "cms_guide_sections"', 'one of more than 4 MB is not');
SELECT throws_ok(
  $$SELECT pg_temp.guide('limits-long', jsonb_build_object('body_text', repeat('a', 4 * 1024 * 1024 + 1)))$$,
  '42501', 'new row violates row-level security policy for table "cms_guide_sections"', 'nor one with a plain copy of that size');
SELECT throws_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a1', jsonb_build_object('body', repeat('a', 64 * 1024 * 1024)))$$,
  '42501', 'new row violates row-level security policy for table "cms_proposals"', 'a proposal on more than 64 MB of text is refused');
SELECT throws_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a1', '{}', jsonb_build_object('body', repeat('a', 64 * 1024 * 1024)))$$,
  '42501', 'new row violates row-level security policy for table "cms_proposals"', 'and so is one that proposes more than that');
SELECT throws_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a1', '"text"')$$,
  '42501', 'new row violates row-level security policy for table "cms_proposals"', 'and one whose text is no object');
RESET ROLE;
SELECT is(pg_temp.writes(), (SELECT n + 2 FROM counted), 'what is refused does not count as a write');
SELECT is_empty(
  $$SELECT slug FROM public.cms_content WHERE slug IN ('limits-huge', 'limits-long')$$, 'and leaves nothing behind');
DELETE FROM public.cms_content WHERE slug IN ('limits-guide', 'limits-large', 'limits-section');
DELETE FROM public.cms_agent_writes;

-- 50 drafts that wait ------------------------------------------------------------------------------
-- 49 drafts the key added before, and the posts that don't count: one that is
-- read, one in the trash, one on the site, one of another key, and a post of a
-- person the key only has a later version in.
CREATE FUNCTION pg_temp.added(p_slug text, p_key uuid, p_state text DEFAULT 'requested', p_status text DEFAULT 'draft',
  p_deleted timestamptz DEFAULT NULL, p_version_after interval DEFAULT '0') RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
  v_at timestamptz := now() - interval '1 day';
BEGIN
  INSERT INTO public.cms_content (type, title, slug, status, review_state, deleted_at, created_at, first_published_at)
  VALUES ('blog', 'Waiting', p_slug, p_status, p_state, p_deleted, v_at, CASE WHEN p_status = 'published' THEN v_at END)
  RETURNING id INTO v_id;
  INSERT INTO public.cms_revisions (content_id, kind, snapshot, agent_key_id, agent_name, created_at)
  VALUES (v_id, 'manual', '{}', p_key, 'Claude', v_at + p_version_after);
END;
$$;
DO $$
BEGIN
  PERFORM pg_temp.added('limits-wait-' || n, (SELECT id FROM key)) FROM generate_series(1, 49) n;
  PERFORM pg_temp.added('limits-read', (SELECT id FROM key), p_state => 'approved');
  PERFORM pg_temp.added('limits-gone', (SELECT id FROM key), p_deleted => now());
  PERFORM pg_temp.added('limits-on-site', (SELECT id FROM key), p_status => 'published');
  PERFORM pg_temp.added('limits-theirs', (SELECT id FROM other));
  PERFORM pg_temp.added('limits-proposed-on', (SELECT id FROM key), p_version_after => '1 hour');
END;
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO cms_agent, service_role;
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT pg_temp.make('limits-50')$$, 'the 50th draft of a key that waits for a read is fine');
SELECT throws_ok($$SELECT pg_temp.make('limits-51')$$, 'P0001', 'cms_agent_too_many_drafts', 'the 51st is not');
RESET ROLE;
SELECT is_empty($$SELECT id FROM public.cms_content WHERE slug = 'limits-51'$$, 'nothing of it is kept');
SELECT is(pg_temp.writes(), 1, 'and it does not count as a write');
SELECT is(
  (SELECT count(*)::int FROM public.platform_events WHERE event_type = 'content.review_changed' AND payload->>'slug' LIKE 'limits-5_'),
  1, 'nor does the team hear of it');
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$SELECT pg_temp.make('limits-other', p_key => (SELECT id FROM other))$$, 'another key still adds drafts');
SELECT lives_ok(
  $$SELECT pg_temp.propose('f6884000-0000-4000-8000-0000000000a1')$$, 'and the key itself still proposes changes');
RESET ROLE;
UPDATE public.cms_content SET review_state = 'changes' WHERE slug = 'limits-wait-1';
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT pg_temp.make('limits-51')$$, 'a draft that is read makes room');
SELECT throws_ok($$SELECT pg_temp.make('limits-52')$$, 'P0001', 'cms_agent_too_many_drafts', 'for one');
RESET ROLE;
UPDATE public.cms_content SET deleted_at = now() WHERE slug = 'limits-wait-2';
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT pg_temp.make('limits-52')$$, 'and so does one that went to the trash');
RESET ROLE;

-- 20 keys that work -------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.new_key(p_n int, p_user uuid DEFAULT 'f6884000-0000-4000-8000-000000000001') RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.cms_create_agent_key(p_user, 'Key ' || p_n, '0000000ee' || lpad(p_n::text, 3, '0'), sha256(p_n::text::bytea), 7);
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO cms_agent, service_role;
SET LOCAL ROLE service_role;
CREATE TEMP TABLE more_keys AS SELECT pg_temp.new_key(n) AS id FROM generate_series(2, 19) n;
SELECT lives_ok('SELECT pg_temp.new_key(20)', 'an admin can have 20 keys that work');
SELECT throws_ok('SELECT pg_temp.new_key(21)', 'P0001', 'cms_agent_too_many_keys', 'not 21');
SELECT lives_ok(
  $$SELECT pg_temp.new_key(22, 'f6884000-0000-4000-8000-000000000002')$$, 'another admin has their own 20');
UPDATE public.cms_agent_keys SET revoked_at = now() WHERE name = 'Key 2';
SELECT lives_ok('SELECT pg_temp.new_key(21)', 'a key that is turned off makes room');
SELECT throws_ok('SELECT pg_temp.new_key(23)', 'P0001', 'cms_agent_too_many_keys', 'for one');
UPDATE public.cms_agent_keys SET created_at = now() - interval '2 days', expires_at = now() WHERE name = 'Key 3';
SELECT lives_ok('SELECT pg_temp.new_key(23)', 'and so does one past its end');
SELECT throws_ok(
  $$SELECT pg_temp.new_key(24, 'f6884000-0000-4000-8000-000000000003')$$,
  'P0001', 'cms_invalid: only an admin can have an agent key', 'someone who is no admin still gets none');
RESET ROLE;

-- Who may call what, and as whom ---------------------------------------------------------------------
SELECT is(
  (SELECT concat_ws(' ', prosecdef, proconfig[1], proowner::regrole) FROM pg_proc
    WHERE oid = 'public.cms_post_version(uuid)'::regprocedure),
  't search_path="" postgres', 'the version of a post is read with its owner''s rights and an empty search path');
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT public.cms_post_version('f6884000-0000-4000-8000-0000000000a1')$$,
  '42501', 'permission denied for function cms_post_version', 'a signed-in user cannot ask for it');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$SELECT public.cms_post_version('f6884000-0000-4000-8000-0000000000a1')$$,
  '42501', 'permission denied for function cms_post_version', 'nor can anon');
RESET ROLE;

-- The two functions that write refuse to run as anyone but the agent role.
ALTER FUNCTION public.cms_agent_insert_draft(uuid, text, jsonb, jsonb) OWNER TO postgres;
ALTER FUNCTION public.cms_agent_propose(uuid, uuid, integer, jsonb, jsonb, text) OWNER TO postgres;
SET LOCAL ROLE service_role;
SELECT throws_ok(
  $$SELECT pg_temp.make('limits-role', p_key => (SELECT id FROM other))$$,
  'P0001', 'cms_agent_role_required', 'with another owner, the function that adds a draft adds nothing');
SELECT throws_ok(
  $$SELECT public.cms_agent_propose((SELECT id FROM other), 'f6884000-0000-4000-8000-0000000000a1', 0, '{}', '{"title": "x"}', NULL)$$,
  'P0001', 'cms_agent_role_required', 'and the one that proposes, proposes nothing');
RESET ROLE;
SELECT is_empty($$SELECT id FROM public.cms_content WHERE slug = 'limits-role'$$, 'no draft was made');

SELECT * FROM finish();
ROLLBACK;
