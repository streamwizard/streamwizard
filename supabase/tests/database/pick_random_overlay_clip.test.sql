-- pick_random_overlay_clip: one random clip for the clips overlay, chosen from
-- the rows its filters allow and read through an index. Clips that just played
-- come last, in the order they are given (20270312100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

-- A has 3 clips, B has 500.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('87200000-0000-4000-8000-0000000000a1', 'pick-a@test.local', '{"provider":"email"}', '{}'),
  ('87200000-0000-4000-8000-0000000000b1', 'pick-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, creator_id, url, broadcaster_name, broadcaster_id, created_at_twitch, user_id, game_id, view_count, is_featured) VALUES
  ('PickA1', 'a1', 'maker', '1', 'https://clips.twitch.tv/PickA1', 'pick_a', '9587200001', '2026-01-01', '87200000-0000-4000-8000-0000000000a1', 'game-1', 5, true),
  ('PickA2', 'a2', 'maker', '1', 'https://clips.twitch.tv/PickA2', 'pick_a', '9587200001', '2026-02-01', '87200000-0000-4000-8000-0000000000a1', 'game-2', 50, false),
  ('PickA3', 'a3', 'other', '2', 'https://clips.twitch.tv/PickA3', 'pick_a', '9587200001', '2026-03-01', '87200000-0000-4000-8000-0000000000a1', 'game-2', 500, false);
INSERT INTO public.clips (twitch_clip_id, title, creator_name, creator_id, url, broadcaster_name, broadcaster_id, created_at_twitch, user_id)
  SELECT 'PickB' || i, 'b', 'maker', '1', 'https://clips.twitch.tv/PickB' || i, 'pick_b', '9587200002', '2026-01-01', '87200000-0000-4000-8000-0000000000b1'
  FROM generate_series(1, 500) AS i;

-- One pick for A, with one filter changed at a time.
CREATE FUNCTION pg_temp.pick_a(
  games text[] DEFAULT '{}', creators text[] DEFAULT '{}', featured boolean DEFAULT false, views integer DEFAULT 0,
  from_time timestamptz DEFAULT NULL, to_time timestamptz DEFAULT NULL, played text[] DEFAULT '{}'
) RETURNS text LANGUAGE sql AS $$
  SELECT twitch_clip_id FROM public.pick_random_overlay_clip(
    '87200000-0000-4000-8000-0000000000a1', '9587200001', NULL, games, creators, featured, views, from_time, to_time, played);
$$;
-- Rows of clips this transaction has read so far.
CREATE FUNCTION pg_temp.clips_read() RETURNS bigint LANGUAGE sql VOLATILE AS $$
  SELECT seq_tup_read + coalesce(idx_tup_fetch, 0) FROM pg_stat_xact_user_tables WHERE relid = 'public.clips'::regclass;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

-- The filters ------------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT matches(pg_temp.pick_a(), '^PickA[123]$', 'a pick is one of the streamer''s own clips');
SELECT is(pg_temp.pick_a(games => '{game-1}'), 'PickA1', 'only clips of the chosen game');
SELECT is(pg_temp.pick_a(creators => '{2}'), 'PickA3', 'only clips of the chosen creator');
SELECT is(pg_temp.pick_a(featured => true), 'PickA1', 'only featured clips');
SELECT is(pg_temp.pick_a(views => 100), 'PickA3', 'only clips with enough views');
SELECT is(pg_temp.pick_a(from_time => '2026-01-15', to_time => '2026-02-15'), 'PickA2', 'only clips from the chosen period');
SELECT is(pg_temp.pick_a(played => '{PickA1,PickA3}'), 'PickA2', 'a clip that was not played recently comes first');
SELECT matches(pg_temp.pick_a(played => '{PickA1,PickA2,PickA3}'), '^PickA[123]$', 'and played clips come back once all were played');
SELECT is(pg_temp.pick_a(played => '{PickA3,PickA1,PickA2}'), 'PickA3', 'in the order they are given, so the one that just played is the last to come back');
SELECT is(
  (SELECT count(*)::integer FROM generate_series(1, 50) WHERE pg_temp.pick_a(games => '{game-2}', played => '{PickA3,PickA2}') = 'PickA2'),
  0, 'with two clips the same one never plays twice in a row');
SELECT is(pg_temp.pick_a(games => '{none}'), NULL, 'no pick when nothing matches');
SELECT is(
  (SELECT twitch_clip_id FROM public.pick_random_overlay_clip(NULL, NULL, '{PickB7}', '{}', '{}', false, 0, NULL, NULL, '{}')),
  'PickB7', 'clips from a folder are found by their ids alone');

-- How many rows it reads ---------------------------------------------------------------
-- Without statistics on a small table a full read looks cheap, so it is switched off:
-- the pick must be able to use an index.
RESET ROLE;
SET LOCAL enable_seqscan = off;
CREATE TEMP TABLE read_counts (step text, rows_read bigint);
INSERT INTO read_counts SELECT 'start', pg_temp.clips_read();
SELECT pg_temp.pick_a();
INSERT INTO read_counts SELECT 'own clips', pg_temp.clips_read();
SELECT twitch_clip_id FROM public.pick_random_overlay_clip(NULL, NULL, '{PickB7,PickB8}', '{}', '{}', false, 0, NULL, NULL, '{}');
INSERT INTO read_counts SELECT 'folder clips', pg_temp.clips_read();
SELECT ok(
  (SELECT max(rows_read) FILTER (WHERE step = 'folder clips') - max(rows_read) FILTER (WHERE step = 'start') FROM read_counts) <= 5,
  'a pick reads the rows it chooses from (3 own clips, 2 folder clips) and no others');

-- Who may call it ------------------------------------------------------------------------
SELECT ok(has_function_privilege('service_role',
  'public.pick_random_overlay_clip(uuid,text,text[],text[],text[],boolean,integer,timestamptz,timestamptz,text[])', 'EXECUTE'),
  'the overlay app''s service role calls it');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.pick_random_overlay_clip(uuid,text,text[],text[],text[],boolean,integer,timestamptz,timestamptz,text[])', 'EXECUTE'),
  'signed-in users do not');

SELECT * FROM finish();
ROLLBACK;
