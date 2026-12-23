-- The widget library reviews and installs the source snapshot taken at
-- submission (20261222162000) and again when the author publishes again
-- (20270222100300), listings point at the author's own widget, and
-- an install counts once per user.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

-- Fixtures -----------------------------------------------------------------------------

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54200000-0000-4000-8000-0000000000a1', 'sw542-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9542000001","nickname":"sw542_a"}'),
  ('54200000-0000-4000-8000-0000000000b1', 'sw542-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_widgets (id, user_id, name, html) VALUES
  ('54200000-0000-4000-8000-0000000000a2', '54200000-0000-4000-8000-0000000000a1', 'Counter', '<b>v1</b>'),
  ('54200000-0000-4000-8000-0000000000b2', '54200000-0000-4000-8000-0000000000b1', 'Other', '<i>b</i>');

-- Widget library: author ------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('54200000-0000-4000-8000-0000000000a2', '54200000-0000-4000-8000-0000000000a1', 'Counter')$$,
  'the author lists their own widget');
-- The snapshot trigger finds no readable widget and refuses before the
-- ownership policy is checked.
SELECT throws_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('54200000-0000-4000-8000-0000000000b2', '54200000-0000-4000-8000-0000000000a1', 'Not mine')$$,
  '23503', NULL, 'nobody can list a widget they do not own');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET source = '{"html":"x"}'$$,
  '42501', NULL, 'the author cannot write the source snapshot');
SELECT throws_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title, source)
    VALUES ('54200000-0000-4000-8000-0000000000a2', '54200000-0000-4000-8000-0000000000a1', 'Own source', '{"html":"x"}')$$,
  '42501', NULL, 'nor bring one along with a submission');
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET id = '54200000-0000-4000-8000-0000000000a3'
WHERE widget_id = '54200000-0000-4000-8000-0000000000a2';

-- Approval (service role) publishes the snapshot.
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<b>v1</b>', 'submitting copies the widget source into the entry');

-- The author changes the code while the entry waits for review.
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widgets SET html = '<script>v2</script>' WHERE id = '54200000-0000-4000-8000-0000000000a2';
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET is_approved = true WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<b>v1</b>', 'approval publishes the submitted snapshot, not later edits');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widget_library_entries SET title = 'Counter 2' WHERE id = '54200000-0000-4000-8000-0000000000a3';
RESET ROLE;
SELECT ok((SELECT NOT is_approved AND source->>'html' = '<script>v2</script>'
    FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  'a listing edit sends the entry back to review with a fresh snapshot');
UPDATE public.overlay_widget_library_entries SET is_approved = true WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<script>v2</script>', 're-approval publishes the re-submitted snapshot');

-- Publishing a widget again writes its one entry again, often with the same
-- title, description and tags (20270222100300).
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widget_library_entries SET title = title, tags = tags WHERE id = '54200000-0000-4000-8000-0000000000a3';
RESET ROLE;
SELECT ok((SELECT is_approved FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  'the same listing for an unchanged widget leaves the entry approved');
SET LOCAL ROLE authenticated;
UPDATE public.overlay_widgets SET html = '<script>v3</script>' WHERE id = '54200000-0000-4000-8000-0000000000a2';
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET likes = likes + 1 WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT ok((SELECT is_approved AND source->>'html' = '<script>v2</script>'
    FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  'server code that touches the entry publishes nothing new');
SET LOCAL ROLE authenticated;
UPDATE public.overlay_widget_library_entries SET title = title, tags = tags WHERE id = '54200000-0000-4000-8000-0000000000a3';
RESET ROLE;
SELECT ok((SELECT NOT is_approved AND source->>'html' = '<script>v3</script>'
    FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  'the same listing for a changed widget goes back to review with the new code');
UPDATE public.overlay_widget_library_entries SET is_approved = true WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<script>v3</script>', 'and approving it publishes that code');

-- Widget library: another user installs -------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<script>v3</script>', 'another user reads the approved snapshot');
SELECT is_empty($$WITH u AS (UPDATE public.overlay_widget_library_entries SET title = 'Taken over' RETURNING 1) SELECT * FROM u$$,
  'another user cannot edit the listing');
SELECT lives_ok($$SELECT public.increment_widget_installs('54200000-0000-4000-8000-0000000000a3')$$, 'an install is counted');
SELECT lives_ok($$SELECT public.increment_widget_installs('54200000-0000-4000-8000-0000000000a3')$$, 'a repeat install does not error');
SELECT throws_ok('SELECT 1 FROM public.overlay_widget_library_installs', '42501', NULL,
  'users cannot read who installed what');
RESET ROLE;
SELECT is((SELECT installs FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  1, 'the same user is counted once');

-- The author's live widget is not part of what others can read.
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.overlay_widgets WHERE id = '54200000-0000-4000-8000-0000000000a2'$$,
  'another user cannot read the author''s widget itself');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
