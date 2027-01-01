-- Clips that were deleted on Twitch (20270315162230): the row and its folders
-- stay, and no function that offers clips gives it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

-- A has two clips on their channel, in one folder with a clip of B. B has a folder too.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('11700000-0000-4000-8000-0000000000a1', 'gone-a@test.local', '{"provider":"email"}', '{}'),
  ('11700000-0000-4000-8000-0000000000b1', 'gone-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES ('11700000-0000-4000-8000-0000000000a1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id)
  VALUES ('11700000-0000-4000-8000-0000000000a1', 'gone_a', '9611700001');
INSERT INTO public.vods (video_id, stream_id, broadcaster_id) VALUES ('sw1170-vod', 'sw1170-stream', '9611700001');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, creator_id, url, thumbnail_url, broadcaster_name, broadcaster_id, created_at_twitch, user_id, view_count, video_id) VALUES
  ('sw1170-there', 'A clip that is there', 'x', '1', 'https://clips.twitch.tv/x', 'https://static-cdn.jtvnw.net/x.jpg', 'gone_a', '9611700001', '2026-01-01', '11700000-0000-4000-8000-0000000000a1', 1000000, 'sw1170-vod'),
  ('sw1170-gone', 'A clip that is gone', 'x', '1', 'https://clips.twitch.tv/x', 'https://static-cdn.jtvnw.net/x.jpg', 'gone_a', '9611700001', '2026-01-02', '11700000-0000-4000-8000-0000000000a1', 2000000, 'sw1170-vod'),
  ('sw1170-bens', 'A clip of B', 'x', '1', 'https://clips.twitch.tv/x', NULL, 'gone_b', '9611700002', '2026-01-03', '11700000-0000-4000-8000-0000000000b1', 1, NULL);
INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('11700000-0000-4000-8000-0000000000f1', '11700000-0000-4000-8000-0000000000a1', 'best', 'best'),
  ('11700000-0000-4000-8000-0000000000f2', '11700000-0000-4000-8000-0000000000a1', 'empty', 'empty'),
  ('11700000-0000-4000-8000-0000000000f3', '11700000-0000-4000-8000-0000000000b1', 'b', 'b');
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('sw1170-there', '11700000-0000-4000-8000-0000000000a1', '11700000-0000-4000-8000-0000000000f1'),
  ('sw1170-gone', '11700000-0000-4000-8000-0000000000a1', '11700000-0000-4000-8000-0000000000f1'),
  ('sw1170-bens', '11700000-0000-4000-8000-0000000000a1', '11700000-0000-4000-8000-0000000000f1'),
  ('sw1170-gone', '11700000-0000-4000-8000-0000000000b1', '11700000-0000-4000-8000-0000000000f3');

-- Which of A's two clips each function gives, for the caller with the service role.
CREATE FUNCTION pg_temp.in_widget() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT twitch_clip_id FROM public.clips_in_folders('11700000-0000-4000-8000-0000000000a1', '{11700000-0000-4000-8000-0000000000f1}') ORDER BY 1;
$$;
CREATE FUNCTION pg_temp.picked() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM generate_series(1, 50), LATERAL public.pick_random_overlay_clip(
    '11700000-0000-4000-8000-0000000000a1', '9611700001', '{sw1170-gone}', '{}', '{}', false, 0, NULL, NULL, '{}');
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SELECT is((SELECT bool_or(gone_from_twitch) FROM public.clips WHERE twitch_clip_id LIKE 'sw1170-%'), false, 'a clip is offered until Twitch says it is gone');
SELECT is((SELECT count(*) FROM public.clips WHERE twitch_clip_id LIKE 'sw1170-%' AND twitch_checked_at = now()), 3::bigint, 'an insert without the time counts as seen now');
SELECT results_eq('SELECT pg_temp.in_widget()', ARRAY['sw1170-bens', 'sw1170-gone', 'sw1170-there'], 'the folder widget has them all before');
SELECT is(pg_temp.picked(), 50::bigint, 'and the random one can be picked');

UPDATE public.clips SET gone_from_twitch = true WHERE twitch_clip_id = 'sw1170-gone';

SELECT results_eq('SELECT pg_temp.in_widget()', ARRAY['sw1170-bens', 'sw1170-there'], 'a gone clip is not in the folder widget');
SELECT is(pg_temp.picked(), 0::bigint, 'a gone clip is never picked at random');
SELECT is((SELECT count(*) FROM public.get_showcase_clips(24, 5) WHERE twitch_clip_id = 'sw1170-gone'), 0::bigint, 'nor on our public pages');
SELECT is((SELECT count(*) FROM public.get_showcase_clips(24, 5) WHERE twitch_clip_id = 'sw1170-there'), 1::bigint, 'where the other one is');
SELECT is(
  (SELECT jsonb_path_query_array(public.get_stream_data('sw1170-vod'), '$.clips[*].twitch_clip_id')),
  '["sw1170-there"]'::jsonb, 'nor on the timeline of its VOD');

-- A, signed in ---------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"11700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq($$SELECT twitch_clip_id FROM public.get_clips_with_folders()$$, ARRAY['sw1170-there'], 'nor among their own clips');
SELECT results_eq($$SELECT twitch_clip_id FROM public.get_clips_with_folders('9611700001', 1)$$, ARRAY['sw1170-there'],
  'nor among a channel''s newest, where it takes no place of the limit');
SELECT results_eq($$SELECT twitch_clip_id FROM public.get_clips_by_folder('best') ORDER BY 1$$, ARRAY['sw1170-bens', 'sw1170-there'], 'nor in its folder');
SELECT results_eq($$SELECT folder_id::text, clip_count FROM public.get_clip_folder_clip_counts() ORDER BY 1$$,
  $$VALUES ('11700000-0000-4000-8000-0000000000f1', 2::bigint), ('11700000-0000-4000-8000-0000000000f2', 0::bigint)$$,
  'the counts are what the folders show, clips of others too, and only of the caller''s folders');
SELECT throws_ok($$UPDATE public.clips SET gone_from_twitch = false WHERE twitch_clip_id = 'sw1170-gone'$$, '42501', NULL, 'a user cannot change the mark');
RESET ROLE;

-- The folders keep it, and it comes back -------------------------------------------
SELECT is((SELECT count(*) FROM public.clip_folder_junction WHERE clip_id = 'sw1170-gone'), 2::bigint, 'a gone clip keeps its place in everybody''s folders');
UPDATE public.clips SET gone_from_twitch = false WHERE twitch_clip_id = 'sw1170-gone';
SELECT results_eq('SELECT pg_temp.in_widget()', ARRAY['sw1170-bens', 'sw1170-gone', 'sw1170-there'], 'it is in its folder again when Twitch gives it again');

-- Who may count --------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.get_clip_folder_clip_counts()', 'EXECUTE'), 'anon cannot count folders');
SELECT ok(has_function_privilege('authenticated', 'public.get_clip_folder_clip_counts()', 'EXECUTE'), 'a signed-in user can');
SELECT ok((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = 'public.get_clip_folder_clip_counts()'::regprocedure),
  'it runs with the owner''s rights and an empty search_path');
SELECT ok(NOT has_function_privilege(r, 'public.clips_in_folders(uuid, uuid[])', 'EXECUTE'), r || ' still cannot call the folder widget''s function')
  FROM unnest(ARRAY['anon', 'authenticated']) AS r;

SELECT * FROM finish();
ROLLBACK;
