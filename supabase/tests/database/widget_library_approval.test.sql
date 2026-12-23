-- 20270102100000: a widget library approval names the content the reviewer was
-- shown (review_hash), and only the service role can give one.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

-- Fixtures -----------------------------------------------------------------------------

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a9900000-0000-4000-8000-0000000000a1', 'wla-author@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9990000001","nickname":"wla_author"}'),
  ('a9900000-0000-4000-8000-0000000000b1', 'wla-other@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_widgets (id, user_id, name, html, js) VALUES
  ('a9900000-0000-4000-8000-0000000000a2', 'a9900000-0000-4000-8000-0000000000a1', 'Counter', '<b>v1</b>', 'one()');

-- The reviewer's copy of the hash, as the review page loads it.
CREATE TEMP TABLE reviewed (step text PRIMARY KEY, review_hash text NOT NULL);
GRANT SELECT ON reviewed TO service_role;

-- Who may approve ----------------------------------------------------------------------

SELECT ok(NOT has_function_privilege('anon', 'public.approve_widget_library_entry(uuid, text)', 'EXECUTE'),
  'anon cannot approve');
SELECT ok(NOT has_function_privilege('authenticated', 'public.approve_widget_library_entry(uuid, text)', 'EXECUTE'),
  'signed-in users cannot approve');
SELECT ok(has_function_privilege('service_role', 'public.approve_widget_library_entry(uuid, text)', 'EXECUTE'),
  'the service role approves');
SELECT ok((SELECT NOT prosecdef AND proconfig @> ARRAY['search_path=""']
    FROM pg_proc WHERE oid = 'public.approve_widget_library_entry(uuid, text)'::regprocedure),
  'approval runs with the caller''s rights and an empty search_path');

-- The author submits -------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a9900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('a9900000-0000-4000-8000-0000000000a2', 'a9900000-0000-4000-8000-0000000000a1', 'Counter')$$,
  'the author submits a widget');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET review_hash = 'x'$$,
  NULL, NULL, 'the author cannot write the review hash');
SELECT throws_ok(
  $$SELECT public.approve_widget_library_entry(
      (SELECT id FROM public.overlay_widget_library_entries WHERE widget_id = 'a9900000-0000-4000-8000-0000000000a2'),
      (SELECT review_hash FROM public.overlay_widget_library_entries WHERE widget_id = 'a9900000-0000-4000-8000-0000000000a2'))$$,
  '42501', NULL, 'the author cannot approve their own submission');
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET id = 'a9900000-0000-4000-8000-0000000000a3'
WHERE widget_id = 'a9900000-0000-4000-8000-0000000000a2';

SELECT matches((SELECT review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  '^[0-9a-f]{64}$', 'a submission gets a review hash');
SELECT is((SELECT review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  (SELECT public.overlay_widget_library_review_hash(title, description, tags, source)
     FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  'the hash covers the title, description, tags and source snapshot');

-- The review page loads the entry.
INSERT INTO reviewed
SELECT 'first', review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3';

-- The author re-submits with other code before the reviewer decides --------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a9900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widgets SET js = 'two()' WHERE id = 'a9900000-0000-4000-8000-0000000000a2';
UPDATE public.overlay_widget_library_entries SET title = 'Counter!' WHERE id = 'a9900000-0000-4000-8000-0000000000a3';
RESET ROLE;

SELECT isnt((SELECT review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  (SELECT review_hash FROM reviewed WHERE step = 'first'),
  'a re-submission changes the review hash');

SET LOCAL ROLE service_role;
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000a3',
    (SELECT review_hash FROM reviewed WHERE step = 'first')),
  false, 'an approval of the earlier content is refused');
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000a3', repeat('0', 64)),
  false, 'so is an approval with a made-up hash');
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000ff',
    (SELECT review_hash FROM reviewed WHERE step = 'first')),
  false, 'and one for an entry that does not exist');
RESET ROLE;
SELECT is((SELECT is_approved FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  false, 'the entry is still waiting for review');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a9900000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'$$,
  'and another user does not see it in the library');
RESET ROLE;

-- The reviewer reloads and approves what is there now ----------------------------------

INSERT INTO reviewed
SELECT 'second', review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3';

SET LOCAL ROLE service_role;
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000a3',
    (SELECT review_hash FROM reviewed WHERE step = 'second')),
  true, 'an approval of the current content goes through');
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000a3',
    (SELECT review_hash FROM reviewed WHERE step = 'second')),
  false, 'approving twice reports that nothing changed');
RESET ROLE;

SELECT is((SELECT review_hash FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  (SELECT review_hash FROM reviewed WHERE step = 'second'),
  'approval leaves the reviewed content as it was');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a9900000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT source->>'js' FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  'two()', 'another user reads the approved source');
RESET ROLE;

-- An edit after approval goes back to review, under a new hash --------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"a9900000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widget_library_entries SET description = 'Counts things' WHERE id = 'a9900000-0000-4000-8000-0000000000a3';
RESET ROLE;

SELECT ok((SELECT NOT e.is_approved AND e.review_hash <> r.review_hash
    FROM public.overlay_widget_library_entries e, reviewed r
    WHERE e.id = 'a9900000-0000-4000-8000-0000000000a3' AND r.step = 'second'),
  'a description edit alone sends the entry back with a new hash');

SET LOCAL ROLE service_role;
SELECT is(public.approve_widget_library_entry('a9900000-0000-4000-8000-0000000000a3',
    (SELECT review_hash FROM reviewed WHERE step = 'second')),
  false, 'the earlier approval does not carry over to the edited listing');
RESET ROLE;
SELECT is((SELECT is_approved FROM public.overlay_widget_library_entries WHERE id = 'a9900000-0000-4000-8000-0000000000a3'),
  false, 'the edited listing waits for a new review');

SELECT * FROM finish();
ROLLBACK;
