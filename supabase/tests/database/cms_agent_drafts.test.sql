-- Drafts an AI agent makes: what the function stores, and what its role can
-- never do, whatever a function or rest-api asks of it.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgrowlocks WITH SCHEMA extensions;
SELECT plan(44);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('f6881000-0000-4000-8000-000000000001', 'admin@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('f6881000-0000-4000-8000-000000000001', 'admin');
CREATE TEMP TABLE key AS SELECT id FROM public.cms_create_agent_key(
  'f6881000-0000-4000-8000-000000000001', 'Claude', '0000000000b1', sha256('b1'), 30);
CREATE TEMP TABLE made (id uuid);
GRANT ALL ON key, made TO service_role, cms_agent;

-- A post on the site, and a draft from before.
INSERT INTO public.cms_content (id, type, title, slug, status, first_published_at, created_at) VALUES
  ('f6881000-0000-4000-8000-0000000000a1', 'guide', 'Live', 'live-guide', 'published', now(), now() - interval '1 day'),
  ('f6881000-0000-4000-8000-0000000000a2', 'guide', 'Older draft', 'older-draft', 'draft', NULL, now() - interval '1 day');

CREATE FUNCTION pg_temp.make(p_fields jsonb DEFAULT '{}', p_type text DEFAULT 'guide') RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_create_draft((SELECT id FROM key), p_type,
    '{"title": "From an agent", "slug": "from-an-agent", "body": {"type": "doc", "content": []}, "body_text": "",
      "toc": [], "word_count": 3, "reading_time_minutes": 1, "prerequisites": []}'::jsonb || p_fields,
    '[{"title": "One", "anchor": "one", "body": {"type": "doc", "content": []}, "body_text": "first"},
      {"title": "Two", "anchor": "two", "body": {"type": "doc", "content": []}, "body_text": "second"}]'::jsonb);
$$;

-- A draft ----------------------------------------------------------------------
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO anon, authenticated, cms_agent, service_role;
SET LOCAL ROLE service_role;
-- Everything that would put it on the site, or say who sees it, asked for at once.
INSERT INTO made SELECT pg_temp.make('{
  "status": "published", "publish_at": "2020-01-01T00:00:00Z", "first_published_at": "2020-01-01T00:00:00Z",
  "scheduled_by": "f6881000-0000-4000-8000-000000000001", "review_state": "approved", "deleted_at": "2020-01-01T00:00:00Z",
  "noindex": true, "comments_enabled": false, "is_featured": true, "pinned_rank": 1, "canonical_url": "https://other.example"
}');
RESET ROLE;

SELECT results_eq(
  'SELECT status, review_state, title, slug FROM public.cms_content WHERE id = (SELECT id FROM made)',
  $$VALUES ('draft', 'requested', 'From an agent', 'from-an-agent')$$, 'it is a draft that waits for a read');
SELECT results_eq(
  $$SELECT publish_at, first_published_at, scheduled_by, deleted_at, canonical_url, pinned_rank::int
    FROM public.cms_content WHERE id = (SELECT id FROM made)$$,
  $$VALUES (NULL::timestamptz, NULL::timestamptz, NULL::uuid, NULL::timestamptz, NULL::text, NULL::int)$$,
  'a date, an address or a place it asked for is ignored');
SELECT results_eq(
  'SELECT noindex, comments_enabled, is_featured FROM public.cms_content WHERE id = (SELECT id FROM made)',
  'VALUES (false, true, false)', 'and so are the settings for who sees it');
SELECT is_empty(
  'SELECT 1 FROM public.cms_content_published WHERE content_id = (SELECT id FROM made)', 'nothing is on the site');
SELECT results_eq(
  $$SELECT position::int, title, anchor FROM public.cms_guide_sections WHERE content_id = (SELECT id FROM made) ORDER BY position$$,
  $$VALUES (0, 'One', 'one'), (1, 'Two', 'two')$$, 'its sections are there, in order');
SELECT results_eq(
  $$SELECT kind, agent_name, agent_key_id = (SELECT id FROM key), created_by, snapshot->>'title', jsonb_array_length(snapshot->'sections')
    FROM public.cms_revisions WHERE content_id = (SELECT id FROM made)$$,
  $$VALUES ('manual', 'Claude', true, 'f6881000-0000-4000-8000-000000000001'::uuid, 'From an agent', 2)$$,
  'the history says which agent made it, and whose agent that is');
SELECT results_eq(
  'SELECT created_by, draft_saved_by FROM public.cms_content WHERE id = (SELECT id FROM made)',
  $$VALUES ('f6881000-0000-4000-8000-000000000001'::uuid, 'f6881000-0000-4000-8000-000000000001'::uuid)$$,
  'the post belongs to the owner of the key');
SELECT results_eq(
  $$SELECT payload->>'state', payload->>'agent_name', payload->>'title' FROM public.platform_events
    WHERE event_type = 'content.review_changed' AND payload->>'content_id' = (SELECT id::text FROM made)$$,
  $$VALUES ('requested', 'Claude', 'From an agent')$$, 'the team hears that one waits for a read');

-- The key --------------------------------------------------------------------------
SET LOCAL ROLE service_role;
UPDATE public.cms_agent_keys SET revoked_at = now();
SELECT throws_ok('SELECT pg_temp.make()', 'P0001', 'cms_agent_key_refused', 'a key that is turned off adds nothing');
UPDATE public.cms_agent_keys SET revoked_at = NULL, created_at = now() - interval '2 days', expires_at = now();
SELECT throws_ok('SELECT pg_temp.make()', 'P0001', 'cms_agent_key_refused', 'nor does one past its end');
UPDATE public.cms_agent_keys SET expires_at = now() + interval '1 day';
DELETE FROM public.user_roles WHERE user_id = 'f6881000-0000-4000-8000-000000000001' AND role = 'admin';
SELECT throws_ok('SELECT pg_temp.make()', 'P0001', 'cms_agent_key_refused', 'nor the key of a removed admin');
INSERT INTO public.user_roles (user_id, role) VALUES ('f6881000-0000-4000-8000-000000000001', 'admin');
SELECT throws_ok(
  $$SELECT public.cms_agent_create_draft(gen_random_uuid(), 'blog', '{}', '[]')$$,
  'P0001', 'cms_agent_key_refused', 'nor a key that does not exist');

RESET ROLE;
-- Two writes at once: the first holds the key, so the second counts after it.
CREATE TEMP TABLE other AS SELECT id FROM public.cms_create_agent_key(
  'f6881000-0000-4000-8000-000000000001', 'Other', '0000000000b2', sha256('b2'), 30);
SELECT public.cms_agent_create_draft((SELECT id FROM other), 'blog', '{"title": "x", "slug": "x", "body": {"type": "doc"},
  "body_text": "", "toc": [], "word_count": 0, "reading_time_minutes": 1, "prerequisites": []}', '[]');
SELECT ok(
  (SELECT 'For Update' = ANY (l.modes) OR 'For No Key Update' = ANY (l.modes) OR 'Update' = ANY (l.modes)
    FROM extensions.pgrowlocks('public.cms_agent_keys') l
    WHERE l.locked_row = (SELECT ctid FROM public.cms_agent_keys WHERE id = (SELECT id FROM other))),
  'a write holds its key until it is done');
DELETE FROM public.cms_agent_keys WHERE id = (SELECT id FROM other);
SET LOCAL ROLE service_role;

-- 60 an hour ------------------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM public.cms_agent_writes), 1, 'a refused write does not count');
INSERT INTO public.cms_agent_writes (agent_key_id, written_at)
SELECT key.id, clock_timestamp() - interval '30 minutes' FROM key, generate_series(1, 58);
SELECT lives_ok('SELECT pg_temp.make()', 'the 60th write in an hour is fine');
SELECT throws_ok('SELECT pg_temp.make()', 'P0001', 'cms_agent_too_many_writes', 'the 61st is not');
UPDATE public.cms_agent_writes SET written_at = clock_timestamp() - interval '61 minutes'
WHERE id IN (SELECT id FROM public.cms_agent_writes ORDER BY id DESC LIMIT 1);
SELECT lives_ok('SELECT pg_temp.make()', 'until one of them is an hour ago');
SELECT is((SELECT count(*)::int FROM public.cms_agent_writes), 60, 'and older ones are cleaned up');
RESET ROLE;
DELETE FROM public.cms_agent_writes;

-- What the role itself can't do --------------------------------------------------
SELECT is(
  (SELECT proowner::regrole::text FROM pg_proc WHERE oid = 'public.cms_agent_insert_draft(uuid, text, jsonb, jsonb)'::regprocedure),
  'cms_agent', 'the function that writes runs as the agent role');
SELECT results_eq(
  $$SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreaterole FROM pg_roles WHERE rolname = 'cms_agent'$$,
  'VALUES (false, false, false, false)', 'which has no powers of its own');
SELECT ok(NOT has_schema_privilege('cms_agent', 'public', 'CREATE'), 'and cannot add anything to the schema');
SELECT is_empty(
  $$SELECT c.relname, x.privilege FROM pg_class c, unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) x(privilege)
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')
      AND has_table_privilege('cms_agent', c.oid, x.privilege)
      AND (c.relname, x.privilege) <> ('cms_agent_writes', 'DELETE')$$,
  'it can change or delete no table but its own count');
SELECT is(
  (SELECT string_agg(DISTINCT table_name || '.' || column_name, ', ') FROM information_schema.column_privileges
    WHERE grantee = 'cms_agent' AND privilege_type = 'UPDATE' AND table_schema = 'public'),
  'cms_agent_keys.last_used_at', 'and no column but when a key was used');
SELECT is_empty(
  $$SELECT p.oid::regprocedure::text FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^cms_' AND p.proowner <> 'cms_agent'::regrole
      AND has_function_privilege('cms_agent', p.oid, 'EXECUTE')
      AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 'cms_agent'::regrole)
      AND p.proname NOT IN ('cms_agent_key_works', 'cms_content_snapshot', 'cms_asset_id_array', 'cms_jsonb_asset_ids',
        'cms_is_valid_slug', 'cms_agent_begin_write', 'cms_post_version')$$,
  'it was given no function that publishes, schedules or deletes');

-- pgTAP lives in this schema.
GRANT USAGE ON SCHEMA extensions TO cms_agent;
SET LOCAL ROLE cms_agent;
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, status) VALUES ('blog', 'x', 'published')$$,
  '42501', 'permission denied for table cms_content', 'it cannot add a post that is live');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, publish_at) VALUES ('blog', 'x', now())$$,
  '42501', 'permission denied for table cms_content', 'or one with a date');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, noindex) VALUES ('blog', 'x', true)$$,
  '42501', 'permission denied for table cms_content', 'or say who can find it');
SELECT throws_ok(
  $$INSERT INTO public.cms_content (type, slug, review_state) VALUES ('blog', 'x', 'approved')$$,
  '42501', 'new row violates row-level security policy for table "cms_content"', 'or approve its own');
SELECT throws_ok(
  $$UPDATE public.cms_content SET title = 'Changed'$$, '42501', NULL, 'it cannot change a post');
SELECT throws_ok(
  $$UPDATE public.cms_content SET status = 'published'$$, '42501', NULL, 'publish one');
SELECT throws_ok('DELETE FROM public.cms_content', '42501', NULL, 'or delete one');
SELECT throws_ok(
  $$INSERT INTO public.cms_content_published (content_id) VALUES ('f6881000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'it cannot touch what is on the site');
SELECT throws_ok('SELECT 1 FROM public.cms_content_published', '42501', NULL, 'or even read it');
SELECT throws_ok(
  $$SELECT public.cms_publish('f6881000-0000-4000-8000-0000000000a2', NULL, NULL)$$, '42501', NULL, 'nor publish through the function');
SELECT throws_ok(
  $$SELECT public.cms_trash('f6881000-0000-4000-8000-0000000000a2', NULL, NULL)$$, '42501', NULL, 'or trash through it');
SELECT throws_ok(
  $$INSERT INTO public.cms_guide_sections (content_id, position, title, anchor)
    VALUES ('f6881000-0000-4000-8000-0000000000a1', 0, 'Extra', 'extra')$$,
  '42501', NULL, 'it cannot add a section to a live post');
SELECT throws_ok(
  $$INSERT INTO public.cms_guide_sections (content_id, position, title, anchor)
    VALUES ('f6881000-0000-4000-8000-0000000000a2', 0, 'Extra', 'extra')$$,
  '42501', NULL, 'or to a draft that was there already');
SELECT throws_ok(
  $$INSERT INTO public.cms_revisions (content_id, kind, snapshot, agent_name)
    VALUES ('f6881000-0000-4000-8000-0000000000a2', 'manual', '{}', 'Claude')$$,
  '42501', NULL, 'or write in another post''s history');
SELECT throws_ok(
  $$INSERT INTO public.cms_revisions (content_id, kind, snapshot) SELECT id, 'manual', '{}' FROM made$$,
  '42501', NULL, 'or in any without a name');
RESET ROLE;

-- Who may call it --------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT agent_key_id FROM public.cms_agent_writes', '42501', NULL, 'a signed-in user cannot read the counts');
SELECT throws_ok(
  $$SELECT public.cms_agent_create_draft(gen_random_uuid(), 'blog', '{}', '[]')$$,
  '42501', 'permission denied for function cms_agent_create_draft', 'or make a draft');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$SELECT public.cms_agent_insert_draft(gen_random_uuid(), 'blog', '{}', '[]')$$,
  '42501', 'permission denied for function cms_agent_insert_draft', 'nor can anon');
RESET ROLE;

DELETE FROM public.cms_agent_keys;
SELECT results_eq(
  'SELECT DISTINCT agent_name, agent_key_id FROM public.cms_revisions WHERE content_id = (SELECT id FROM made)',
  $$VALUES ('Claude'::text, NULL::uuid)$$, 'the name outlives the key');
SELECT results_eq(
  $$SELECT status, title FROM public.cms_content WHERE id = 'f6881000-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('published', 'Live')$$, 'the live post is what it was');

SELECT * FROM finish();
ROLLBACK;
