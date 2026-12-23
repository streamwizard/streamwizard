-- Shared workflows (20270221101000): makers only read their own row, a submission belongs to the workflow's owner and its live version,
-- and an approval only takes what the admin looked at.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(25);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('61400000-0000-4000-8000-0000000000a1', 'sw-a@test.local', '{"provider":"email"}', '{}'),
  ('61400000-0000-4000-8000-0000000000b1', 'sw-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.workflows (id, user_id, name) VALUES
  ('61400000-0000-4000-8000-0000000000c1', '61400000-0000-4000-8000-0000000000a1', 'Mine'),
  ('61400000-0000-4000-8000-0000000000c2', '61400000-0000-4000-8000-0000000000a1', 'Also mine');
INSERT INTO public.workflow_revisions (workflow_id, version, definition)
  SELECT id, 3, '{"schemaVersion":1}' FROM public.workflows WHERE id::text LIKE '61400000-%';
UPDATE public.workflows SET current_version = 3 WHERE id::text LIKE '61400000-%';

CREATE FUNCTION pg_temp.submit(p_user text, p_version integer, p_name text DEFAULT 'First', p_workflow text DEFAULT 'c1') RETURNS boolean LANGUAGE sql AS $$
  SELECT public.submit_shared_workflow(('61400000-0000-4000-8000-0000000000' || p_user)::uuid, ('61400000-0000-4000-8000-0000000000' || p_workflow)::uuid,
    p_version, p_name, 'What it does', '{"definition":{}}', false)
$$;
CREATE FUNCTION pg_temp.shared() RETURNS public.shared_workflows LANGUAGE sql AS $$
  SELECT * FROM public.shared_workflows WHERE workflow_id = '61400000-0000-4000-8000-0000000000c1'
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

-- Who may touch it -------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT id FROM public.shared_workflows', '42501', NULL, 'visitors can''t read the table');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"61400000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$UPDATE public.shared_workflows SET published_at = now()$$, '42501', NULL, 'signed-in users can''t change it');
SELECT throws_ok($$SELECT public.submit_shared_workflow('61400000-0000-4000-8000-0000000000a1', '61400000-0000-4000-8000-0000000000c1', 3, 'x', 'x', '{}', true)$$, '42501', NULL, 'nor submit past the server');
SELECT throws_ok($$SELECT public.approve_shared_workflow('61400000-0000-4000-8000-0000000000c1', '61400000-0000-4000-8000-0000000000c1', 'x')$$, '42501', NULL, 'nor approve');
RESET ROLE;

SET LOCAL ROLE service_role;
-- Sending in ---------------------------------------------------------------------
SELECT is(pg_temp.submit('b1', 3), false, 'someone else''s workflow can''t be shared');
SELECT is(pg_temp.submit('a1', 2), false, 'nor a version that isn''t the live one');
SELECT is((pg_temp.shared()).id, NULL, 'and nothing was stored');
SELECT is(pg_temp.submit('a1', 3), true, 'the owner shares the live version');
SELECT is((pg_temp.shared()).published_at, NULL, 'it isn''t in the library yet');

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT results_eq('SELECT pending_name FROM public.shared_workflows', ARRAY['First'], 'the maker reads their own');
SELECT set_config('request.jwt.claims', '{"sub":"61400000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal2"}', true);
SELECT is_empty('SELECT 1 FROM public.shared_workflows', 'nobody else does');
RESET ROLE;
SET LOCAL ROLE service_role;

-- Approving ------------------------------------------------------------------------
CREATE TEMP TABLE seen ON COMMIT DROP AS SELECT (pg_temp.shared()).id, (pg_temp.shared()).submission_id;
SELECT is(pg_temp.submit('a1', 3, 'Second'), true, 'the owner sends it again');
SELECT is(public.approve_shared_workflow((SELECT id FROM seen), (SELECT submission_id FROM seen), 'first'), NULL, 'what the admin looked at is gone, so nothing is approved');
SELECT is((pg_temp.shared()).published_at, NULL, 'and nothing is published');
SELECT is(public.approve_shared_workflow((SELECT id FROM seen), (pg_temp.shared()).submission_id, 'second'), 'second', 'the newest one can be approved');
SELECT results_eq('SELECT (s).name, (s).version, (s).submission_id, (s).pending_content FROM pg_temp.shared() s', $$VALUES ('Second', 3, NULL::uuid, NULL::jsonb)$$, 'it moved into the library');

-- A change ---------------------------------------------------------------------------
SELECT is(pg_temp.submit('a1', 3, 'Third'), true, 'a change can be sent');
SELECT results_eq('SELECT (s).name, (s).pending_name FROM pg_temp.shared() s', $$VALUES ('Second', 'Third')$$, 'the library keeps the approved one');
SELECT is(public.approve_shared_workflow((SELECT id FROM seen), (pg_temp.shared()).submission_id, 'third'), 'second', 'approving it keeps the address');
SELECT is((pg_temp.shared()).name, 'Third', 'and shows the change');

-- The row is all or nothing, and leaves with the workflow ------------------------------
SELECT throws_ok($$UPDATE public.shared_workflows SET content = NULL WHERE slug = 'second'$$, '23514', NULL, 'the library side is complete or empty');
SELECT throws_ok($$UPDATE public.shared_workflows SET submitted_at = now() WHERE slug = 'second'$$, '23514', NULL, 'so is the review side');
SELECT is(pg_temp.submit('a1', 3, 'Other', 'c2'), true, 'a second one');
DELETE FROM public.workflows WHERE id = '61400000-0000-4000-8000-0000000000c1';
SELECT is((pg_temp.shared()).id, NULL, 'deleting the workflow takes it out of the library');
RESET ROLE;
DELETE FROM auth.users WHERE id = '61400000-0000-4000-8000-0000000000a1';
SELECT is_empty($$SELECT 1 FROM public.shared_workflows WHERE user_id = '61400000-0000-4000-8000-0000000000a1'$$, 'deleting the account takes out the rest');

SELECT * FROM finish();
ROLLBACK;
