-- A change an AI agent proposes to a post, and what an admin does with it.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(33);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('f6882000-0000-4000-8000-000000000001', 'owner@example.test', '{"provider":"email"}', '{}'),
  ('f6882000-0000-4000-8000-000000000002', 'editor@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES
  ('f6882000-0000-4000-8000-000000000001', 'admin'), ('f6882000-0000-4000-8000-000000000002', 'admin');
CREATE TEMP TABLE key AS SELECT id FROM public.cms_create_agent_key(
  'f6882000-0000-4000-8000-000000000001', 'Claude', '0000000000c1', sha256('c1'), 30);
CREATE TEMP TABLE made (n serial, id uuid);
GRANT ALL ON key, made, made_n_seq TO service_role, cms_agent;

-- A guide that is on the site.
INSERT INTO public.cms_authors (id, slug, name) VALUES ('b6882000-0000-4000-8000-000000000001', 'p-author', 'Author');
INSERT INTO public.cms_categories (id, slug, name) VALUES ('c6882000-0000-4000-8000-000000000001', 'p-obs', 'OBS');
INSERT INTO public.cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  ('fa882000-0000-4000-8000-000000000001', 'cms/pgtap/proposal.png', 'image/png', 100, 16, 9, 'x', 'ready');
INSERT INTO public.cms_content (id, type, title, slug) VALUES
  ('f6882000-0000-4000-8000-0000000000a1', 'guide', '', 'p-guide');
SELECT public.cms_save_draft('f6882000-0000-4000-8000-0000000000a1', 'f6882000-0000-4000-8000-000000000002', NULL,
  '{"title": "Live title", "summary": "Live summary", "excerpt": "Live excerpt", "noindex": true, "difficulty": "beginner",
    "body_text": "Live text", "cover_asset_id": "fa882000-0000-4000-8000-000000000001",
    "body": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Live text"}]}]}}',
  '[{"id": "f6882000-0000-4000-8000-0000000000b1", "title": "One", "anchor": "one", "body_text": "First"}]',
  '{b6882000-0000-4000-8000-000000000001}', '{c6882000-0000-4000-8000-000000000001}', p_revision => 'manual');
SELECT public.cms_publish('f6882000-0000-4000-8000-0000000000a1', NULL, NULL);

CREATE FUNCTION pg_temp.post() RETURNS public.cms_content LANGUAGE sql AS $$
  SELECT * FROM public.cms_content WHERE id = 'f6882000-0000-4000-8000-0000000000a1';
$$;
/** Everything of the post there is, and all that waits to be refreshed on the site. */
CREATE FUNCTION pg_temp.everything() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'post', to_jsonb(pg_temp.post()),
    'sections', (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.cms_guide_sections s),
    'live', (SELECT jsonb_agg(to_jsonb(p)) FROM public.cms_content_published p),
    'versions', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.cms_revisions r),
    'refreshes', (SELECT jsonb_agg(to_jsonb(q)) FROM public.cms_revalidate_queue q));
$$;
CREATE FUNCTION pg_temp.propose(p_version int DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_propose((SELECT id FROM key), 'f6882000-0000-4000-8000-0000000000a1',
    coalesce(p_version, (pg_temp.post()).content_version), '{"title": "Live title"}', '{"title": "Agent title"}', 'Clearer');
$$;
CREATE FUNCTION pg_temp.take(p_n int, p_fields jsonb DEFAULT '{"title": "Agent title"}', p_lock int DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.cms_take_proposal((SELECT id FROM made WHERE n = p_n), 'f6882000-0000-4000-8000-000000000002',
    coalesce(p_lock, (pg_temp.post()).lock_version), p_fields, NULL);
$$;

-- A proposal on a post that is on the site -------------------------------------
CREATE TEMP TABLE before AS SELECT pg_temp.everything() AS v;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, cms_agent, service_role;
SET LOCAL ROLE service_role;
INSERT INTO made (id) SELECT pg_temp.propose();
RESET ROLE;
SELECT is(pg_temp.everything(), (SELECT v FROM before), 'nothing about the post changed: draft, live copy, history or what gets refreshed');
SELECT results_eq(
  $$SELECT status, agent_name, created_by, base_version, note, proposed->>'title' FROM public.cms_proposals$$,
  $$SELECT 'open', 'Claude', 'f6882000-0000-4000-8000-000000000001'::uuid, (pg_temp.post()).content_version, 'Clearer', 'Agent title'$$,
  'it says which agent made it, for whom, and on which version of the text');
SELECT is((SELECT count(*)::int FROM public.cms_agent_writes), 1, 'it counts as a write');

SELECT throws_ok($$SELECT pg_temp.propose((pg_temp.post()).content_version - 1)$$, 'P0001', 'cms_conflict',
  'one made on an older text is refused');
UPDATE public.cms_content SET deleted_at = now() WHERE id = (pg_temp.post()).id;
SELECT throws_ok('SELECT pg_temp.propose()', 'P0001', 'cms_not_found', 'a post in the trash takes none');
UPDATE public.cms_content SET deleted_at = NULL WHERE id = (pg_temp.post()).id;
UPDATE public.cms_agent_keys SET revoked_at = now();
SELECT throws_ok('SELECT pg_temp.propose()', 'P0001', 'cms_agent_key_refused', 'a key that is turned off proposes nothing');
UPDATE public.cms_agent_keys SET revoked_at = NULL;

-- 50 open ones --------------------------------------------------------------------
INSERT INTO public.cms_proposals (content_id, agent_key_id, agent_name, base_version, base, proposed)
  SELECT (pg_temp.post()).id, (SELECT id FROM key), 'Claude', 1, '{}', '{}' FROM generate_series(1, 48);
SELECT lives_ok('SELECT pg_temp.propose()', 'the 50th open proposal is fine');
SELECT throws_ok('SELECT pg_temp.propose()', 'P0001', 'cms_agent_too_many_proposals', 'the 51st is not');
UPDATE public.cms_proposals SET status = 'dismissed', decided_at = now() WHERE base_version = 1 AND proposed = '{}';
SELECT lives_ok('SELECT pg_temp.propose()', 'one that is decided makes room');

-- What the agent's role can't do ----------------------------------------------------
GRANT USAGE ON SCHEMA extensions TO cms_agent;
SET LOCAL ROLE cms_agent;
SELECT throws_ok($$UPDATE public.cms_proposals SET status = 'taken'$$, '42501', NULL, 'an agent can''t take a proposal over');
SELECT throws_ok('DELETE FROM public.cms_proposals', '42501', NULL, 'or delete one');
SELECT throws_ok(
  $$INSERT INTO public.cms_proposals (content_id, agent_name, base_version, base, proposed, status, decided_at)
    VALUES ('f6882000-0000-4000-8000-0000000000a1', 'x', 1, '{}', '{}', 'taken', now())$$,
  '42501', NULL, 'or add one that is decided already');
SELECT throws_ok(
  $$SELECT public.cms_take_proposal((SELECT id FROM public.cms_proposals LIMIT 1), NULL, 1, '{}', NULL)$$,
  '42501', NULL, 'or call what takes one over');
SELECT throws_ok($$UPDATE public.cms_content SET title = 'x'$$, '42501', NULL, 'or change a post');
RESET ROLE;
SELECT is(
  (SELECT rolname::text FROM pg_proc JOIN pg_roles r ON r.oid = proowner WHERE proname = 'cms_agent_propose'), 'cms_agent',
  'the function that adds one runs as the agent role');

-- Taking one over -------------------------------------------------------------------
UPDATE public.cms_content SET draft_saved_at = now() - interval '1 hour' WHERE id = (pg_temp.post()).id;
UPDATE public.cms_revisions SET created_at = created_at - interval '1 hour';
SELECT public.cms_save_draft((pg_temp.post()).id, 'f6882000-0000-4000-8000-000000000002', NULL, '{"title": "Newer title"}', p_revision => 'none');
CREATE TEMP TABLE live AS SELECT to_jsonb(p) AS v FROM public.cms_content_published p;
SELECT throws_ok(format('SELECT pg_temp.take(1, p_lock => %s)', (pg_temp.post()).lock_version - 1), 'P0001', 'cms_conflict',
  'not when someone saved in between');
SELECT is((SELECT status FROM public.cms_proposals WHERE id = (SELECT id FROM made WHERE n = 1)), 'open', 'and then it stays open');
SELECT throws_ok(
  $$SELECT public.cms_take_proposal((SELECT id FROM made WHERE n = 1), NULL, NULL, '{}', NULL)$$,
  'P0001', 'cms_invalid: a lock version is required', 'nor without saying which version it was');
SET LOCAL ROLE service_role;
CREATE TEMP TABLE taken AS SELECT pg_temp.take(1) AS v;
RESET ROLE;
SELECT is((pg_temp.post()).title, 'Agent title', 'the draft has the new text');
SELECT is((pg_temp.post()).summary, 'Live summary', 'what isn''t in it stays');
SELECT is((SELECT title FROM public.cms_guide_sections), 'One', 'sections too');
SELECT is((pg_temp.post()).noindex, true, 'and the settings');
SELECT is((SELECT (v->>'lock_version')::int FROM taken), (pg_temp.post()).lock_version, 'the editor hears the new lock version');
SELECT is((SELECT to_jsonb(p) FROM public.cms_content_published p), (SELECT v FROM live), 'the site still shows what it showed');
SELECT is((pg_temp.post()).draft_saved_by, 'f6882000-0000-4000-8000-000000000002'::uuid, 'the save is of who took it over');
SELECT is(
  (SELECT string_agg(concat_ws('|', kind, agent_name, snapshot->>'title'), ', ' ORDER BY created_at DESC) FROM (
    SELECT * FROM public.cms_revisions ORDER BY created_at DESC LIMIT 2) r),
  'manual|Claude|Agent title, restore|Newer title',
  'the history has the text it replaced, and then the agent''s, with its name');
SELECT is((SELECT created_by FROM public.cms_revisions WHERE agent_name = 'Claude'), 'f6882000-0000-4000-8000-000000000001'::uuid,
  'and whose agent it is');
SELECT results_eq(
  'SELECT status, decided_by, decided_at IS NOT NULL FROM public.cms_proposals WHERE id = (SELECT id FROM made WHERE n = 1)',
  $$VALUES ('taken', 'f6882000-0000-4000-8000-000000000002'::uuid, true)$$, 'the proposal says who took it over');
SELECT throws_ok('SELECT pg_temp.take(1)', 'P0001', 'cms_not_found', 'only once');

-- One that changes nothing anymore.
INSERT INTO made (id) SELECT pg_temp.propose();
CREATE TEMP TABLE versions AS SELECT count(*) AS n FROM public.cms_revisions;
SELECT pg_temp.take(2);
SELECT is((SELECT count(*) FROM public.cms_revisions), (SELECT n FROM versions), 'the same text adds no version');

-- What stays --------------------------------------------------------------------------
DELETE FROM public.cms_agent_keys;
SELECT is((SELECT count(*)::int FROM public.cms_revisions WHERE agent_name = 'Claude'), 1, 'the name outlives the key');
SELECT is((SELECT count(*)::int FROM public.cms_proposals WHERE agent_name = 'Claude' AND status = 'open'), 2, 'and so do open proposals');

-- Other roles --------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT 1 FROM public.cms_proposals', '42501', NULL, 'nobody reads them with a session');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
