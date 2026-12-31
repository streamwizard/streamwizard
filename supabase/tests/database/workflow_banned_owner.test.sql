-- Workflows of a banned account (20270314120000): they stay off while the ban
-- stands, and the owner can switch them on again once it is over.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('10950000-0000-4000-8000-0000000000a1', 'banned-owner-a@test.local', '{"provider":"email"}', '{}'),
  ('10950000-0000-4000-8000-0000000000b1', 'banned-owner-b@test.local', '{"provider":"email"}', '{}');

-- Saves the workflow with this name, new or again, as its owner.
CREATE FUNCTION pg_temp.save(p_name text, p_on boolean, p_user uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql AS $$
  SELECT s.enabled FROM public.save_workflow_version(
    (SELECT w.id FROM public.workflows w WHERE w.name = p_name AND w.user_id = coalesce(p_user, auth.uid())), p_name, p_on, '{"schemaVersion":1}', 1,
    'streamwizard', 'schedule.time', 'schedule.time', '{}', p_user) s
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"10950000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT is(pg_temp.save('one', true), true, 'before the ban a workflow goes on');
SELECT is(pg_temp.save('two', true), true, 'and so does another');
RESET ROLE;

-- What the ban does ---------------------------------------------------------------
UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = '10950000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok($$UPDATE public.workflows SET enabled = false WHERE user_id = '10950000-0000-4000-8000-0000000000a1' AND enabled$$,
  'the ban switches them off');
SELECT throws_ok($$SELECT pg_temp.save('two', true, '10950000-0000-4000-8000-0000000000a1')$$, '42501', 'account is banned', 'our server can''t switch one on either');

-- As the owner --------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"10950000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'one'$$, '42501', 'account is banned', 'a switch is refused');
SELECT throws_ok($$SELECT pg_temp.save('one', true)$$, '42501', 'account is banned', 'so is a save that switches it on');
SELECT throws_ok($$SELECT pg_temp.save('new', true)$$, '42501', 'account is banned', 'and a new one that is on');
SELECT is(pg_temp.save('one', NULL), false, 'a save that leaves it off goes through');
SELECT is_empty('SELECT 1 FROM public.workflows WHERE enabled', 'nothing is on');
SELECT throws_ok('SELECT public.refuse_workflow_of_banned_account()', '42501', NULL, 'only the trigger runs the check');

-- Somebody else, and a ban that is over -------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"10950000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is(pg_temp.save('theirs', true), true, 'another account isn''t affected');
RESET ROLE;
UPDATE auth.users SET banned_until = now() - interval '1 second' WHERE id = '10950000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"10950000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'one'$$, 'a ban that has passed doesn''t count');
RESET ROLE;
UPDATE auth.users SET banned_until = NULL WHERE id = '10950000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE authenticated;
SELECT lives_ok($$UPDATE public.workflows SET enabled = true WHERE name = 'two'$$, 'nor does one that was lifted');
SELECT results_eq('SELECT count(*)::int FROM public.workflows WHERE enabled', ARRAY[2], 'both are on again');

SELECT * FROM finish();
ROLLBACK;
