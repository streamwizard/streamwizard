-- get_clips_with_folders (20270114100500): the clip browser reads one
-- channel's clips, or the caller's own, with the caller's folders. Another
-- channel's clips come back without the owner's account id, and nobody sees
-- another user's folders.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(26);

-- A owns channel 9514000301, B owns 9514000302, C has neither channel nor clips.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51400000-0000-4000-8000-0000000003a1', 'sw514-clips-a@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000003b1', 'sw514-clips-b@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000003c1', 'sw514-clips-c@test.local', '{"provider":"email"}', '{}');
-- Clips a1..a4 are A's, on A's channel, oldest to newest. "a-held-by-b" is on
-- A's channel under B's account; "b-held-by-a" is on B's channel under A's.
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id) VALUES
  ('sw514-a1', 'A one', 'x', 'https://clips.test/a1', 'a', '2026-06-01 10:00+00', '51400000-0000-4000-8000-0000000003a1', '9514000301', '1'),
  ('sw514-a2', 'A two', 'x', 'https://clips.test/a2', 'a', '2026-06-02 10:00+00', '51400000-0000-4000-8000-0000000003a1', '9514000301', '1'),
  ('sw514-a3', 'A three', 'x', 'https://clips.test/a3', 'a', '2026-06-03 10:00+00', '51400000-0000-4000-8000-0000000003a1', '9514000301', '1'),
  ('sw514-a4', 'A four', 'x', 'https://clips.test/a4', 'a', '2026-06-04 10:00+00', '51400000-0000-4000-8000-0000000003a1', '9514000301', '1'),
  ('sw514-a-held-by-b', 'A, held by B', 'x', 'https://clips.test/ab', 'a', '2026-06-05 10:00+00', '51400000-0000-4000-8000-0000000003b1', '9514000301', '1'),
  ('sw514-b1', 'B one', 'x', 'https://clips.test/b1', 'b', '2026-06-01 11:00+00', '51400000-0000-4000-8000-0000000003b1', '9514000302', '1'),
  ('sw514-b-held-by-a', 'B, held by A', 'x', 'https://clips.test/ba', 'b', '2026-06-06 10:00+00', '51400000-0000-4000-8000-0000000003a1', '9514000302', '1');
INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('51400000-0000-4000-8000-0000000003a2', '51400000-0000-4000-8000-0000000003a1', 'Best', 'best'),
  ('51400000-0000-4000-8000-0000000003a3', '51400000-0000-4000-8000-0000000003a1', 'Funny', 'funny'),
  ('51400000-0000-4000-8000-0000000003b2', '51400000-0000-4000-8000-0000000003b1', 'Saved', 'saved');
-- A files a1 twice and b1 once; B files a1 once.
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('sw514-a1', '51400000-0000-4000-8000-0000000003a1', '51400000-0000-4000-8000-0000000003a2'),
  ('sw514-a1', '51400000-0000-4000-8000-0000000003a1', '51400000-0000-4000-8000-0000000003a3'),
  ('sw514-b1', '51400000-0000-4000-8000-0000000003a1', '51400000-0000-4000-8000-0000000003a2'),
  ('sw514-a1', '51400000-0000-4000-8000-0000000003b1', '51400000-0000-4000-8000-0000000003b2');

-- The function itself ------------------------------------------------------------
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_clips_with_folders(text, integer)'::regprocedure),
  'the clip browser function runs with the owner''s rights (clip rows are owner-only)');
SELECT ok((SELECT proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = 'public.get_clips_with_folders(text, integer)'::regprocedure),
  'it has an empty search_path');
SELECT ok(NOT has_function_privilege('anon', 'public.get_clips_with_folders(text, integer)', 'EXECUTE'),
  'anon cannot execute it');
SELECT ok(has_function_privilege('authenticated', 'public.get_clips_with_folders(text, integer)', 'EXECUTE'),
  'authenticated can execute it');
SELECT ok(has_function_privilege('service_role', 'public.get_clips_with_folders(text, integer)', 'EXECUTE'),
  'the service role can execute it');

-- User A -------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000003a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders() ORDER BY created_at_twitch$$,
  ARRAY['sw514-a1', 'sw514-a2', 'sw514-a3', 'sw514-a4', 'sw514-b-held-by-a'],
  'without a channel, a user gets the clips under their own account, on any channel');
SELECT results_eq(
  $$SELECT DISTINCT user_id FROM public.get_clips_with_folders()$$,
  ARRAY['51400000-0000-4000-8000-0000000003a1'::uuid], 'their own clips keep their account id');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders('9514000301') ORDER BY created_at_twitch$$,
  ARRAY['sw514-a1', 'sw514-a2', 'sw514-a3', 'sw514-a4', 'sw514-a-held-by-b'],
  'with a channel, a user gets every clip of that channel and none of another');
SELECT results_eq(
  $$SELECT twitch_clip_id || ':' || coalesce(user_id::text, 'hidden') FROM public.get_clips_with_folders('9514000301')
    WHERE twitch_clip_id IN ('sw514-a4', 'sw514-a-held-by-b') ORDER BY created_at_twitch$$,
  ARRAY['sw514-a4:51400000-0000-4000-8000-0000000003a1', 'sw514-a-held-by-b:hidden'],
  'a clip under another account comes back without that account''s id');
SELECT results_eq(
  $$SELECT folders::text FROM public.get_clips_with_folders() WHERE twitch_clip_id = 'sw514-a1'$$,
  ARRAY['[{"id": "51400000-0000-4000-8000-0000000003a2", "href": "best", "name": "Best"}, {"id": "51400000-0000-4000-8000-0000000003a3", "href": "funny", "name": "Funny"}]'],
  'a clip lists each of the caller''s folders it is filed in');
SELECT results_eq(
  $$SELECT folders::text FROM public.get_clips_with_folders() WHERE twitch_clip_id = 'sw514-a2'$$,
  ARRAY['[]'], 'a clip in no folder has an empty folder list');
SELECT results_eq(
  $$SELECT twitch_clip_id || ':' || jsonb_array_length(folders) FROM public.get_clips_with_folders('9514000302') ORDER BY created_at_twitch$$,
  ARRAY['sw514-b1:1', 'sw514-b-held-by-a:0'],
  'another channel''s clips show the caller''s own folders');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders('9514000301', 2) ORDER BY created_at_twitch DESC$$,
  ARRAY['sw514-a-held-by-b', 'sw514-a4'], 'a limit keeps the newest clips of the channel');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders(NULL, 3) ORDER BY created_at_twitch DESC$$,
  ARRAY['sw514-b-held-by-a', 'sw514-a4', 'sw514-a3'], 'a limit keeps the newest of the caller''s own clips');
SELECT is_empty($$SELECT 1 FROM public.get_clips_with_folders('9514000301', 0)$$, 'a limit of zero returns nothing');
SELECT is_empty($$SELECT 1 FROM public.get_clips_with_folders('sw514-no-such-channel')$$,
  'an unknown channel has no clips');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders('9514000301') WHERE title ILIKE '%t%' ORDER BY view_count, created_at_twitch DESC LIMIT 1$$,
  ARRAY['sw514-a3'], 'the result can be filtered, sorted and paged like a table');

-- User B -------------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000003b1","role":"authenticated","aal":"aal1"}';

SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_clips_with_folders() ORDER BY created_at_twitch$$,
  ARRAY['sw514-b1', 'sw514-a-held-by-b'], 'another user gets only the clips under their own account');
SELECT results_eq(
  $$SELECT twitch_clip_id || ':' || coalesce(user_id::text, 'hidden') FROM public.get_clips_with_folders('9514000301')
    WHERE twitch_clip_id IN ('sw514-a1', 'sw514-a-held-by-b') ORDER BY created_at_twitch$$,
  ARRAY['sw514-a1:hidden', 'sw514-a-held-by-b:51400000-0000-4000-8000-0000000003b1'],
  'another user browses A''s channel without A''s account id');
SELECT results_eq(
  $$SELECT folders::text FROM public.get_clips_with_folders('9514000301') WHERE twitch_clip_id = 'sw514-a1'$$,
  ARRAY['[{"id": "51400000-0000-4000-8000-0000000003b2", "href": "saved", "name": "Saved"}]'],
  'another user sees only their own folders on A''s clip');

-- A user with no clips -----------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000003c1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.get_clips_with_folders()$$, 'a user with no clips gets an empty list');
SELECT results_eq(
  $$SELECT count(*)::int || ':' || count(user_id)::int || ':' || sum(jsonb_array_length(folders))::int FROM public.get_clips_with_folders('9514000301')$$,
  ARRAY['5:0:0'], 'they browse a channel without account ids or folders');
RESET ROLE;

-- Visitors -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok($$SELECT * FROM public.get_clips_with_folders()$$, '42501', NULL, 'anon cannot list clips');
SELECT throws_ok($$SELECT * FROM public.get_clips_with_folders('9514000301')$$, '42501', NULL, 'anon cannot list a channel''s clips');
RESET ROLE;

-- The service role ---------------------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT results_eq(
  $$SELECT count(*)::int || ':' || count(user_id)::int FROM public.get_clips_with_folders('9514000301')$$,
  ARRAY['5:0'], 'the service role lists a channel''s clips, without account ids');
SELECT is_empty($$SELECT 1 FROM public.get_clips_with_folders()$$, 'without a user there are no own clips');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
