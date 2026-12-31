-- clips_in_folders and pick_random_clip_in_folders: the clips a clips widget with
-- folders as its source plays (20270314143100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(12);

-- A has a big folder (1200 clips) and a small one with one clip of the big folder and
-- one of B's channel. B has a folder too.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('87210000-0000-4000-8000-0000000000a1', 'folders-a@test.local', '{"provider":"email"}', '{}'),
  ('87210000-0000-4000-8000-0000000000b1', 'folders-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, creator_id, url, broadcaster_name, broadcaster_id, created_at_twitch, user_id, view_count)
  SELECT 'FolderA' || i, 'a', 'maker', '1', 'https://clips.twitch.tv/FolderA' || i, 'folders_a', '9587210001', '2026-01-01', '87210000-0000-4000-8000-0000000000a1', i
  FROM generate_series(1, 1201) AS i;
INSERT INTO public.clips (twitch_clip_id, title, creator_name, creator_id, url, broadcaster_name, broadcaster_id, created_at_twitch, user_id, view_count)
  VALUES ('FolderB1', 'b', 'maker', '1', 'https://clips.twitch.tv/FolderB1', 'folders_b', '9587210002', '2026-01-01', '87210000-0000-4000-8000-0000000000b1', 5000);
INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('87210000-0000-4000-8000-00000000fa01', '87210000-0000-4000-8000-0000000000a1', 'big', 'big'),
  ('87210000-0000-4000-8000-00000000fa02', '87210000-0000-4000-8000-0000000000a1', 'small', 'small'),
  ('87210000-0000-4000-8000-00000000fb01', '87210000-0000-4000-8000-0000000000b1', 'of b', 'of-b');
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id)
  SELECT 'FolderA' || i, '87210000-0000-4000-8000-0000000000a1', '87210000-0000-4000-8000-00000000fa01' FROM generate_series(1, 1200) AS i;
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('FolderA1', '87210000-0000-4000-8000-0000000000a1', '87210000-0000-4000-8000-00000000fa02'),
  ('FolderB1', '87210000-0000-4000-8000-0000000000a1', '87210000-0000-4000-8000-00000000fa02'),
  ('FolderA2', '87210000-0000-4000-8000-0000000000b1', '87210000-0000-4000-8000-00000000fb01');

CREATE FUNCTION pg_temp.in_folders(VARIADIC folders text[]) RETURNS SETOF public.clips LANGUAGE sql AS $$
  SELECT * FROM public.clips_in_folders('87210000-0000-4000-8000-0000000000a1',
    ARRAY(SELECT ('87210000-0000-4000-8000-00000000' || f)::uuid FROM unnest(folders) f));
$$;
-- One random clip of A's folder.
CREATE FUNCTION pg_temp.pick(folder text, views integer DEFAULT 0, played text[] DEFAULT '{}') RETURNS text LANGUAGE sql AS $$
  SELECT twitch_clip_id FROM public.pick_random_clip_in_folders('87210000-0000-4000-8000-0000000000a1',
    ARRAY[('87210000-0000-4000-8000-00000000' || folder)::uuid], '{}', '{}', false, views, NULL, NULL, played);
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

SELECT is((SELECT count(*)::integer FROM pg_temp.in_folders('fa01')), 1200, 'every clip of a big folder');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM pg_temp.in_folders('fa01') ORDER BY view_count DESC, id DESC LIMIT 2$$,
  ARRAY['FolderA1200', 'FolderA1199'], 'the caller''s order counts for all of them');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM pg_temp.in_folders('fa02') ORDER BY 1$$,
  ARRAY['FolderA1', 'FolderB1'], 'a clip of another channel that is in the folder comes along');
SELECT is((SELECT count(*)::integer FROM pg_temp.in_folders('fa01', 'fa02')), 1201, 'a clip in two folders is there once');
SELECT is_empty($$SELECT 1 FROM pg_temp.in_folders('fb01')$$, 'nothing from somebody else''s folder');
SELECT is_empty($$SELECT 1 FROM public.clips_in_folders('87210000-0000-4000-8000-0000000000a1', '{}')$$, 'nothing without a folder');

SELECT is(pg_temp.pick('fa01', views => 1200), 'FolderA1200', 'a random clip of a big folder, by the filters');
SELECT is(pg_temp.pick('fa02', played => '{FolderB1}'), 'FolderA1', 'one that was not played yet comes first');
SELECT is(pg_temp.pick('fb01'), NULL, 'no random clip from somebody else''s folder');
RESET ROLE;

-- Who may call them ------------------------------------------------------------------------
SELECT ok(
  has_function_privilege('service_role', 'public.clips_in_folders(uuid,uuid[])', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.pick_random_clip_in_folders(uuid,uuid[],text[],text[],boolean,integer,timestamptz,timestamptz,text[])', 'EXECUTE'),
  'the apps'' service role calls them');
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.clips_in_folders(uuid,uuid[])', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.pick_random_clip_in_folders(uuid,uuid[],text[],text[],boolean,integer,timestamptz,timestamptz,text[])', 'EXECUTE'),
  'signed-in users do not');
SELECT ok(
  NOT has_function_privilege('anon', 'public.clips_in_folders(uuid,uuid[])', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.pick_random_clip_in_folders(uuid,uuid[],text[],text[],boolean,integer,timestamptz,timestamptz,text[])', 'EXECUTE'),
  'nor visitors');

SELECT * FROM finish();
ROLLBACK;
