-- Keys for AI agents: a key works only while its owner's account does.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('f6883000-0000-4000-8000-000000000001', 'owner@example.test', '{"provider":"email"}', '{}'),
  ('f6883000-0000-4000-8000-000000000002', 'other@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES
  ('f6883000-0000-4000-8000-000000000001', 'admin'), ('f6883000-0000-4000-8000-000000000002', 'admin');
CREATE TEMP TABLE key AS SELECT id FROM public.cms_create_agent_key(
  'f6883000-0000-4000-8000-000000000001', 'Claude', '0000000000d1', sha256('d1'), 30);
CREATE TEMP TABLE other AS SELECT id FROM public.cms_create_agent_key(
  'f6883000-0000-4000-8000-000000000002', 'Other', '0000000000d2', sha256('d2'), 30);
GRANT ALL ON key, other TO service_role, cms_agent;
INSERT INTO public.cms_content (id, type, title, slug) VALUES
  ('f6883000-0000-4000-8000-0000000000a1', 'blog', 'A post', 'owner-post');

CREATE FUNCTION pg_temp.draft(p_slug text, p_key uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_create_draft(coalesce(p_key, (SELECT id FROM key)), 'blog',
    jsonb_build_object('title', 'From an agent', 'slug', p_slug, 'body', '{"type": "doc", "content": []}'::jsonb,
      'body_text', '', 'toc', '[]'::jsonb, 'word_count', 0, 'reading_time_minutes', 1, 'prerequisites', '[]'::jsonb),
    '[]'::jsonb);
$$;
CREATE FUNCTION pg_temp.propose() RETURNS uuid LANGUAGE sql AS $$
  SELECT public.cms_agent_propose((SELECT id FROM key), 'f6883000-0000-4000-8000-0000000000a1',
    (SELECT content_version FROM public.cms_content WHERE id = 'f6883000-0000-4000-8000-0000000000a1'),
    '{"title": "A post"}', '{"title": "A better post"}', NULL);
$$;
CREATE FUNCTION pg_temp.owner(p_banned_until timestamptz, p_deleted_at timestamptz DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  UPDATE auth.users SET banned_until = p_banned_until, deleted_at = p_deleted_at
  WHERE id = 'f6883000-0000-4000-8000-000000000001';
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

SET LOCAL ROLE service_role;
PREPARE works AS SELECT works FROM public.cms_find_agent_key('0000000000d1');
PREPARE other_works AS SELECT works FROM public.cms_find_agent_key('0000000000d2');

-- An account that works -----------------------------------------------------------
SELECT results_eq('works', ARRAY[true], 'the key of an admin whose account works, works');
SELECT lives_ok($$SELECT pg_temp.draft('owner-one')$$, 'and adds a draft');
SELECT lives_ok('SELECT pg_temp.propose()', 'and proposes a change');
RESET ROLE;

-- A banned account ----------------------------------------------------------------
SELECT pg_temp.owner(now() + interval '10 years');
SET LOCAL ROLE service_role;
SELECT results_eq('works', ARRAY[false], 'the key of a banned account does not work');
SELECT throws_ok($$SELECT pg_temp.draft('owner-two')$$, 'P0001', 'cms_agent_key_refused', 'it adds no draft');
SELECT throws_ok('SELECT pg_temp.propose()', 'P0001', 'cms_agent_key_refused', 'and proposes nothing');
SELECT results_eq('other_works', ARRAY[true], 'the key of another admin still works');
SELECT lives_ok($$SELECT pg_temp.draft('other-one', (SELECT id FROM other))$$, 'and still adds a draft');
RESET ROLE;

SELECT pg_temp.owner(now() + interval '1 minute');
SET LOCAL ROLE service_role;
SELECT results_eq('works', ARRAY[false], 'a ban that ends soon still counts');
RESET ROLE;
SELECT pg_temp.owner(now() - interval '1 minute');
SET LOCAL ROLE service_role;
SELECT results_eq('works', ARRAY[true], 'when the ban is over the key works again');
SELECT lives_ok($$SELECT pg_temp.draft('owner-three')$$, 'and adds a draft again');
RESET ROLE;

-- A deleted account ---------------------------------------------------------------
SELECT pg_temp.owner(NULL, now());
SET LOCAL ROLE service_role;
SELECT results_eq('works', ARRAY[false], 'the key of a deleted account does not work');
SELECT throws_ok($$SELECT pg_temp.draft('owner-four')$$, 'P0001', 'cms_agent_key_refused', 'and adds no draft');
RESET ROLE;
SELECT pg_temp.owner(NULL, NULL);

-- A key that works needs all of it ---------------------------------------------------
SET LOCAL ROLE service_role;
UPDATE public.cms_agent_keys SET revoked_at = now() WHERE id = (SELECT id FROM key);
SELECT results_eq('works', ARRAY[false], 'a key that is turned off stays off, whatever the account');
UPDATE public.cms_agent_keys SET revoked_at = NULL WHERE id = (SELECT id FROM key);
DELETE FROM public.user_roles WHERE user_id = 'f6883000-0000-4000-8000-000000000001' AND role = 'admin';
SELECT results_eq('works', ARRAY[false], 'and an account that works is not enough without the admin role');
RESET ROLE;

-- Who may ask -----------------------------------------------------------------------
SELECT is(
  (SELECT concat_ws(' ', prosecdef, proconfig[1], proowner::regrole) FROM pg_proc
    WHERE oid = 'public.cms_agent_key_works(public.cms_agent_keys)'::regprocedure),
  't search_path="" postgres', 'the rule runs with its owner''s rights and an empty search path');
SELECT is(
  (SELECT string_agg(r.rolname::text, ', ' ORDER BY r.rolname::text) FROM pg_roles r
    WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'cms_agent')
      AND has_function_privilege(r.oid, 'public.cms_agent_key_works(public.cms_agent_keys)'::regprocedure, 'EXECUTE')),
  'cms_agent, service_role', 'only the service role and the agent role may call it');
-- pgTAP lives in this schema.
GRANT USAGE ON SCHEMA extensions TO cms_agent;
SET LOCAL ROLE cms_agent;
SELECT throws_ok('SELECT id FROM auth.users', '42501', NULL, 'the agent role itself still reads no accounts');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT public.cms_agent_key_works(NULL::public.cms_agent_keys)$$,
  '42501', 'permission denied for function cms_agent_key_works', 'a signed-in user cannot ask whether a key works');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
