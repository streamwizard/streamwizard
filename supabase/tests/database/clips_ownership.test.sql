-- Clip folders, folder entries, clips and the clip sync state belong to their
-- user; the sync row is read-only for users (20261030150000). Clip rows are
-- readable by their owner only; other channels' clips come through the
-- definer functions, without the owner's id (20261216200000). Only the server
-- writes clips, and the showcase lists a channel's own clips (20261222140000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(46);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('50900000-0000-4000-8000-0000000005a1', 'sw509-clips-a@test.local', '{"provider":"email"}', '{}'),
  ('50900000-0000-4000-8000-0000000005b1', 'sw509-clips-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.twitch_clip_syncs (user_id, last_sync, clip_count, sync_status) VALUES
  ('50900000-0000-4000-8000-0000000005a1', now() - interval '2 hours', 3, 'completed');
INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('50900000-0000-4000-8000-0000000005a2', '50900000-0000-4000-8000-0000000005a1', 'A folder', 'a-folder'),
  ('50900000-0000-4000-8000-0000000005b2', '50900000-0000-4000-8000-0000000005b1', 'B folder', 'b-folder');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id) VALUES
  ('sw509-clip-a', 'A clip', 'a', 'https://clips.test/a', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501');
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('sw509-clip-a', '50900000-0000-4000-8000-0000000005a1', '50900000-0000-4000-8000-0000000005a2');

-- Owner ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000005a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT title FROM public.clips$$, ARRAY['A clip'], 'the owner reads their clip row');
SELECT results_eq($$SELECT user_id FROM public.get_all_clips_with_folders() WHERE twitch_clip_id = 'sw509-clip-a'$$,
  ARRAY['50900000-0000-4000-8000-0000000005a1'::uuid], 'the clip browser keeps the owner''s id on their own clip');

SELECT throws_ok(
  $$INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id)
    VALUES ('sw533-own-insert', 'mine', 'a', 'https://www.twitch.tv/a/clip/x', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501')$$,
  '42501', NULL, 'the owner cannot insert a clip, even for their own channel');
SELECT throws_ok($$UPDATE public.clips SET view_count = 99 WHERE twitch_clip_id = 'sw509-clip-a'$$,
  '42501', NULL, 'the owner cannot edit their clip');
SELECT throws_ok($$DELETE FROM public.clips WHERE twitch_clip_id = 'sw509-clip-a'$$,
  '42501', NULL, 'the owner cannot delete their clip');

SELECT results_eq('SELECT clip_count FROM public.twitch_clip_syncs', ARRAY[3], 'the owner reads their sync state');
SELECT throws_ok($$UPDATE public.twitch_clip_syncs SET last_sync = now() - interval '1 day', sync_status = 'failed'$$,
  '42501', NULL, 'the owner cannot reset the sync cooldown');
SELECT throws_ok($$DELETE FROM public.twitch_clip_syncs$$,
  '42501', NULL, 'the owner cannot delete the sync row');
SELECT throws_ok(
  $$INSERT INTO public.twitch_clip_syncs (user_id, last_sync, clip_count, sync_status) VALUES ('50900000-0000-4000-8000-0000000005a1', now(), 0, 'syncing')$$,
  '42501', NULL, 'the owner cannot write a sync row');
SELECT results_eq('SELECT name FROM public.clip_folders', ARRAY['A folder'], 'the owner reads only their own folders');
SELECT results_eq('SELECT clip_id FROM public.clip_folder_junction', ARRAY['sw509-clip-a'], 'the owner reads their folder entries');

-- Another signed-in user -------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000005b1","role":"authenticated","aal":"aal1"}';

SELECT is_empty('SELECT 1 FROM public.twitch_clip_syncs', 'another user cannot read the sync state');
SELECT is_empty($$SELECT 1 FROM public.clip_folders WHERE id = '50900000-0000-4000-8000-0000000005a2'$$,
  'another user cannot read the folder');
SELECT is_empty(
  $$WITH u AS (UPDATE public.clip_folders SET name = 'mine now' WHERE id = '50900000-0000-4000-8000-0000000005a2' RETURNING 1) SELECT * FROM u$$,
  'another user cannot rename the folder');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.clip_folders WHERE id = '50900000-0000-4000-8000-0000000005a2' RETURNING 1) SELECT * FROM d$$,
  'another user cannot delete the folder');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('50900000-0000-4000-8000-0000000005a1', 'planted', 'planted')$$,
  '42501', NULL, 'another user cannot create a folder in A''s name');
SELECT is_empty('SELECT 1 FROM public.clip_folder_junction', 'another user cannot read the folder entries');
SELECT throws_ok(
  $$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES ('sw509-clip-a', '50900000-0000-4000-8000-0000000005b1', '50900000-0000-4000-8000-0000000005a2')$$,
  '42501', NULL, 'another user cannot file clips into A''s folder');
SELECT lives_ok(
  $$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES ('sw509-clip-a', '50900000-0000-4000-8000-0000000005b1', '50900000-0000-4000-8000-0000000005b2')$$,
  'a user files a visible clip into their own folder');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.clip_folder_junction WHERE user_id = '50900000-0000-4000-8000-0000000005a1' RETURNING 1) SELECT * FROM d$$,
  'another user cannot remove A''s folder entries');
SELECT is_empty($$SELECT 1 FROM public.clips WHERE twitch_clip_id = 'sw509-clip-a'$$,
  'another user cannot read the clip row');
SELECT results_eq(
  $$SELECT title || ':' || coalesce(user_id::text, 'hidden') FROM public.get_all_clips_with_folders() WHERE twitch_clip_id = 'sw509-clip-a'$$,
  ARRAY['A clip:hidden'], 'the clip browser shows another channel''s clip without its owner');
SELECT results_eq(
  $$SELECT folders::text FROM public.get_all_clips_with_folders() WHERE twitch_clip_id = 'sw509-clip-a'$$,
  ARRAY['[{"id": "50900000-0000-4000-8000-0000000005b2", "href": "b-folder", "name": "B folder"}]'],
  'the clip browser lists only the caller''s own folders');
SELECT is_empty($$SELECT 1 FROM public.get_clips_by_folder('a-folder')$$,
  'another user cannot list A''s folder by its href');
SELECT results_eq($$SELECT title FROM public.get_clips_by_folder('b-folder')$$,
  ARRAY['A clip'], 'a user lists their own folder, with another channel''s clip in it');
SELECT throws_ok(
  $$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES ('sw509-no-such-clip', '50900000-0000-4000-8000-0000000005b1', '50900000-0000-4000-8000-0000000005b2')$$,
  '42501', NULL, 'a user cannot file a clip that was never synced');
SELECT throws_ok(
  $$UPDATE public.clips SET title = 'defaced' WHERE twitch_clip_id = 'sw509-clip-a'$$,
  '42501', NULL, 'another user cannot edit the clip');
SELECT throws_ok(
  $$DELETE FROM public.clips WHERE twitch_clip_id = 'sw509-clip-a'$$,
  '42501', NULL, 'another user cannot delete the clip');
SELECT throws_ok(
  $$INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id)
    VALUES ('sw509-clip-planted', 'x', 'x', 'https://clips.test/x', 'x', now(), '50900000-0000-4000-8000-0000000005a1', '1', '1')$$,
  '42501', NULL, 'another user cannot insert clips in A''s name');
SELECT throws_ok($$SELECT * FROM public.get_showcase_clips(8, 2)$$,
  '42501', NULL, 'a signed-in user cannot call the showcase function');
RESET ROLE;

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.twitch_clip_syncs', '42501', NULL, 'anon reads no sync state');
SELECT throws_ok('SELECT 1 FROM public.clip_folders', '42501', NULL, 'anon reads no folders');
SELECT throws_ok($$UPDATE public.twitch_clip_syncs SET clip_count = 0$$,
  '42501', NULL, 'anon cannot write sync state');
SELECT throws_ok('SELECT 1 FROM public.clips', '42501', NULL, 'anon reads no clip rows');
SELECT throws_ok($$SELECT * FROM public.get_all_clips_with_folders()$$,
  '42501', NULL, 'anon cannot call the clip browser');
SELECT throws_ok($$SELECT * FROM public.get_showcase_clips(8, 2)$$,
  '42501', NULL, 'anon cannot call the showcase function (the web app reads it server-side)');
SELECT throws_ok($$SELECT public.get_stream_data('sw509-vod')$$,
  '42501', NULL, 'anon cannot call the VOD page''s stream data function');
RESET ROLE;

-- Grants -----------------------------------------------------------------------
SELECT ok(NOT has_table_privilege(r, 'public.clips', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
  r || ' has no write privilege on clips')
  FROM unnest(ARRAY['anon', 'authenticated']) AS r;
SELECT ok(has_table_privilege('authenticated', 'public.clips', 'SELECT'), 'authenticated keeps its read grant on clips');
SELECT ok(has_function_privilege('authenticated', 'public.get_stream_data(text)', 'EXECUTE'),
  'authenticated still calls the stream data function');

-- Showcase, as the server calls it ---------------------------------------------
-- A has channel 9509000501 connected, B has no channel. Every row but
-- sw533-synced and sw533-no-embed fails exactly one showcase rule.
INSERT INTO public.integrations (user_id) VALUES ('50900000-0000-4000-8000-0000000005a1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id) VALUES
  ('50900000-0000-4000-8000-0000000005a1', 'sw533_a', '9509000501');

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok(
  $$INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, embed_url, thumbnail_url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id, view_count) VALUES
    ('sw533-synced', 'A synced clip', 'a', 'https://www.twitch.tv/a/clip/synced', 'https://clips.twitch.tv/embed?clip=synced', 'https://static-cdn.jtvnw.net/a.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 1999999999),
    ('sw533-no-embed', 'Short link, no embed', 'a', 'https://clips.twitch.tv/short', NULL, 'https://clips-media-assets2.twitch.tv/n.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 1999999998),
    ('sw533-other-account', 'Under another account', 'b', 'https://www.twitch.tv/a/clip/other', 'https://clips.twitch.tv/embed?clip=other', 'https://static-cdn.jtvnw.net/o.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005b1', '9509000501', '9509000501', 2000000000),
    ('sw533-other-channel', 'From another channel', 'a', 'https://www.twitch.tv/c/clip/other', 'https://clips.twitch.tv/embed?clip=other', 'https://static-cdn.jtvnw.net/c.jpg', 'c', now(), '50900000-0000-4000-8000-0000000005a1', '9509000599', '9509000599', 2000000000),
    ('sw533-url', 'Link off Twitch', 'a', 'https://twitch.tv.example.test/clip', 'https://clips.twitch.tv/embed?clip=url', 'https://static-cdn.jtvnw.net/u.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 2000000000),
    ('sw533-embed', 'Embed off Twitch', 'a', 'https://www.twitch.tv/a/clip/embed', 'https://example.test/embed?clip=x', 'https://static-cdn.jtvnw.net/e.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 2000000000),
    ('sw533-thumb', 'Thumbnail off Twitch', 'a', 'https://www.twitch.tv/a/clip/thumb', 'https://clips.twitch.tv/embed?clip=thumb', 'https://example.test/t.jpg', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 2000000000)$$,
  'the service role inserts clips');
SELECT results_eq(
  $$SELECT twitch_clip_id FROM public.get_showcase_clips(24, 5) WHERE twitch_clip_id LIKE 'sw533-%'$$,
  ARRAY['sw533-synced', 'sw533-no-embed'],
  'the showcase lists the channel''s own clips, not ones under another account, from another channel or with links off Twitch');
SELECT lives_ok(
  $$INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id, view_count)
    VALUES ('sw533-synced', 'Synced again', 'a', 'https://www.twitch.tv/a/clip/synced', 'a', now(), '50900000-0000-4000-8000-0000000005a1', '9509000501', '9509000501', 7)
    ON CONFLICT (twitch_clip_id) DO UPDATE SET title = excluded.title, view_count = excluded.view_count$$,
  'the service role upserts a synced clip');
SELECT results_eq($$SELECT title || ':' || view_count FROM public.clips WHERE twitch_clip_id = 'sw533-synced'$$,
  ARRAY['Synced again:7'], 'the upsert updates the row');
SELECT results_eq(
  $$WITH d AS (DELETE FROM public.clips WHERE twitch_clip_id = 'sw533-synced' RETURNING twitch_clip_id) SELECT * FROM d$$,
  ARRAY['sw533-synced'], 'the service role deletes a clip');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
