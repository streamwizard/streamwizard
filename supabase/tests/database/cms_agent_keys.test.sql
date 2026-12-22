-- Keys for AI agents: who has one, how long it works, who can see it.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(20);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('f6880000-0000-4000-8000-000000000001', 'admin@example.test', '{"provider":"email"}', '{}'),
  ('f6880000-0000-4000-8000-000000000002', 'streamer@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('f6880000-0000-4000-8000-000000000001', 'admin');

SET LOCAL ROLE service_role;

-- Making one ------------------------------------------------------------------
SELECT is(
  (SELECT expires_at FROM public.cms_create_agent_key(
    'f6880000-0000-4000-8000-000000000001', 'Claude', '0000000000a1', sha256('one'), 90)),
  now() + interval '2160 hours', 'a key works for the days it was given');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', 'Long', '0000000000a2', sha256('x'), 91)$$,
  '23514', NULL, 'and for 90 at most');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', 'Never', '0000000000a2', sha256('x'), 0)$$,
  '23514', NULL, 'and not for none');
SELECT throws_ok(
  $$UPDATE public.cms_agent_keys SET expires_at = created_at + interval '2161 hours'$$,
  '23514', NULL, 'it cannot be extended past 90 days');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000002', 'Mine', '0000000000a2', sha256('x'), 7)$$,
  'P0001', 'cms_invalid: only an admin can have an agent key', 'someone who is no admin gets none');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', '  ', '0000000000a2', sha256('x'), 7)$$,
  '23514', NULL, 'it needs a name');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', 'Raw', '0000000000a2', 'the key itself', 7)$$,
  '23514', NULL, 'only a hash fits');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', 'Twin', '0000000000a1', sha256('x'), 7)$$,
  '23505', NULL, 'two keys never share an id');

-- Whether it works -------------------------------------------------------------
PREPARE works AS SELECT works FROM public.cms_find_agent_key('0000000000a1');
SELECT results_eq('works', ARRAY[true], 'a new key works');
SELECT results_eq(
  $$SELECT user_id, name, key_hash FROM public.cms_find_agent_key('0000000000a1')$$,
  $$VALUES ('f6880000-0000-4000-8000-000000000001'::uuid, 'Claude'::text, sha256('one'))$$,
  'and is found with its owner and hash');
SELECT is_empty($$SELECT * FROM public.cms_find_agent_key('0000000000ff')$$, 'an unknown one is not found');

UPDATE public.cms_agent_keys SET revoked_at = now();
SELECT results_eq('works', ARRAY[false], 'a key that is turned off does not work');
UPDATE public.cms_agent_keys SET revoked_at = NULL, created_at = now() - interval '2 days', expires_at = now();
SELECT results_eq('works', ARRAY[false], 'a key past its end does not work');
UPDATE public.cms_agent_keys SET expires_at = now() + interval '1 minute';
SELECT results_eq('works', ARRAY[true], 'and right before it does');
DELETE FROM public.user_roles WHERE user_id = 'f6880000-0000-4000-8000-000000000001' AND role = 'admin';
SELECT results_eq('works', ARRAY[false], 'the key of a removed admin does not work');
RESET ROLE;

-- Who can see it ---------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT id FROM public.cms_agent_keys', '42501', NULL, 'anon cannot read keys');
SELECT throws_ok(
  $$SELECT * FROM public.cms_find_agent_key('0000000000a1')$$,
  '42501', 'permission denied for function cms_find_agent_key', 'or look one up');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT id FROM public.cms_agent_keys', '42501', NULL, 'a signed-in user cannot read keys');
SELECT throws_ok(
  $$SELECT public.cms_create_agent_key('f6880000-0000-4000-8000-000000000001', 'Mine', '0000000000a3', sha256('x'), 7)$$,
  '42501', 'permission denied for function cms_create_agent_key', 'or make one');
RESET ROLE;

DELETE FROM auth.users WHERE id = 'f6880000-0000-4000-8000-000000000001';
SELECT is_empty('SELECT id FROM public.cms_agent_keys', 'keys go with their owner''s account');

SELECT * FROM finish();
ROLLBACK;
