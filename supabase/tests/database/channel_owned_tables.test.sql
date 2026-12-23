-- Tables keyed by a Twitch channel (vods, stream_viewer_counts, stream_labels,
-- system_events, commands, pending_clips): a signed-in user reads and writes
-- the rows of their own channel only, and the policies look the caller's
-- channel up once per statement (20270114100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(44);

-- A owns channel 9514000001, B owns 9514000002, C has no channel.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('51400000-0000-4000-8000-0000000001a1', 'sw514-channel-a@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000001b1', 'sw514-channel-b@test.local', '{"provider":"email"}', '{}'),
  ('51400000-0000-4000-8000-0000000001c1', 'sw514-channel-c@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES
  ('51400000-0000-4000-8000-0000000001a1'),
  ('51400000-0000-4000-8000-0000000001b1')
  ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id) VALUES
  ('51400000-0000-4000-8000-0000000001a1', 'sw514_a', '9514000001'),
  ('51400000-0000-4000-8000-0000000001b1', 'sw514_b', '9514000002');
-- Linking a channel creates its default commands; start from known rows.
DELETE FROM public.commands WHERE channel_id IN ('9514000001', '9514000002');

INSERT INTO public.vods (stream_id, video_id, broadcaster_id) VALUES
  ('sw514-a-stream-1', 'sw514-a-video-1', '9514000001'),
  ('sw514-a-stream-2', 'sw514-a-video-2', '9514000001'),
  ('sw514-b-stream-1', 'sw514-b-video-1', '9514000002');
INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, viewer_count, offset_seconds) VALUES
  ('sw514-a-stream-1', '9514000001', 11, 0),
  ('sw514-a-stream-1', '9514000001', 12, 60),
  ('sw514-b-stream-1', '9514000002', 21, 0);
INSERT INTO public.stream_labels (broadcaster_id, latest_follower) VALUES
  ('9514000001', '{"name":"follows-a"}'),
  ('9514000002', '{"name":"follows-b"}');
INSERT INTO public.system_events (event_type, provider, broadcaster_id) VALUES
  ('sw514.for-a', 'system', '9514000001'),
  ('sw514.for-b', 'system', '9514000002'),
  ('sw514.for-nobody', 'system', NULL);
INSERT INTO public.custom_commands (id, command, message) VALUES
  ('51400000-0000-4000-8000-0000000001a2', '!sw514a', 'a'),
  ('51400000-0000-4000-8000-0000000001a3', '!sw514a2', 'a2'),
  ('51400000-0000-4000-8000-0000000001b2', '!sw514b', 'b');
-- A signed-in user adds default commands only; custom ones are written by the service role.
INSERT INTO public.default_chat_commands (id, command, message) VALUES
  ('51400000-0000-4000-8000-0000000001d1', '!sw514d', 'd');
INSERT INTO public.commands (id, channel_id, custom_command_id, enabled) VALUES
  ('51400000-0000-4000-8000-0000000001a4', '9514000001', '51400000-0000-4000-8000-0000000001a2', true),
  ('51400000-0000-4000-8000-0000000001b4', '9514000002', '51400000-0000-4000-8000-0000000001b2', true);
INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES
  ('sw514-pending-a', '9514000001'),
  ('sw514-pending-b', '9514000002');

-- How the policies are written ---------------------------------------------------
SELECT col_is_unique('public', 'integrations_twitch', ARRAY['user_id'],
  'an account has at most one channel, so one lookup covers every channel it owns');
SELECT is_empty(
  $$SELECT tablename || ': ' || policyname FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('vods', 'stream_viewer_counts', 'stream_labels', 'system_events', 'commands', 'pending_clips')
      AND (coalesce(qual, '') ~ 'user_owns_channel' OR coalesce(with_check, '') ~ 'user_owns_channel')$$,
  'no policy on these tables checks ownership with a function call per row');
SELECT is_empty(
  $$SELECT tablename || ': ' || policyname FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('vods', 'stream_viewer_counts', 'stream_labels', 'system_events', 'commands', 'pending_clips')
      AND regexp_replace(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
            '\( SELECT (public\.)?jwt_broadcaster_id\(\) AS jwt_broadcaster_id\)', '', 'g') ~ 'jwt_broadcaster_id'$$,
  'every channel lookup in these policies runs once per statement');
SELECT results_eq(
  $$SELECT count(*)::int FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('vods', 'stream_viewer_counts', 'stream_labels', 'system_events', 'commands', 'pending_clips')
      AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '\( SELECT (public\.)?jwt_broadcaster_id\(\)'$$,
  ARRAY[10], 'the ten channel policies compare the column with the caller''s channel');

-- Owner of channel A -------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000001a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT stream_id FROM public.vods ORDER BY stream_id$$,
  ARRAY['sw514-a-stream-1', 'sw514-a-stream-2'], 'the owner reads their channel''s VODs only');
SELECT results_eq($$SELECT viewer_count FROM public.stream_viewer_counts ORDER BY viewer_count$$,
  ARRAY[11, 12], 'the owner reads their channel''s viewer counts only');
SELECT results_eq($$SELECT latest_follower ->> 'name' FROM public.stream_labels$$,
  ARRAY['follows-a'], 'the owner reads their channel''s stream labels only');
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type LIKE 'sw514.%'$$,
  ARRAY['sw514.for-a'], 'the owner reads their channel''s system events, not other channels'' or channel-less ones');
SELECT results_eq($$SELECT clip_id FROM public.pending_clips$$,
  ARRAY['sw514-pending-a'], 'the owner reads their channel''s pending clips only');
SELECT results_eq($$SELECT id FROM public.commands$$,
  ARRAY['51400000-0000-4000-8000-0000000001a4'::uuid], 'the owner reads their channel''s commands only');

SELECT lives_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id) VALUES ('9514000001', '51400000-0000-4000-8000-0000000001d1')$$,
  'the owner adds a command to their channel');
SELECT throws_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id) VALUES ('9514000002', '51400000-0000-4000-8000-0000000001d1')$$,
  '42501', NULL, 'the owner cannot add a command to another channel');
SELECT results_eq(
  $$WITH u AS (UPDATE public.commands SET enabled = false WHERE id = '51400000-0000-4000-8000-0000000001a4' RETURNING enabled) SELECT * FROM u$$,
  ARRAY[false], 'the owner changes their own command');
SELECT is_empty(
  $$WITH u AS (UPDATE public.commands SET enabled = false WHERE id = '51400000-0000-4000-8000-0000000001b4' RETURNING 1) SELECT * FROM u$$,
  'the owner cannot change another channel''s command');
SELECT throws_ok(
  $$UPDATE public.commands SET channel_id = '9514000002' WHERE id = '51400000-0000-4000-8000-0000000001a4'$$,
  '42501', NULL, 'the owner cannot move a command to another channel');
SELECT results_eq(
  $$WITH d AS (DELETE FROM public.commands WHERE default_command_id = '51400000-0000-4000-8000-0000000001d1' RETURNING channel_id) SELECT * FROM d$$,
  ARRAY['9514000001'], 'the owner deletes their own command');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.commands WHERE id = '51400000-0000-4000-8000-0000000001b4' RETURNING 1) SELECT * FROM d$$,
  'the owner cannot delete another channel''s command');

SELECT lives_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('sw514-pending-a2', '9514000001')$$,
  'the owner queues a pending clip for their channel');
SELECT throws_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('sw514-pending-planted', '9514000002')$$,
  '42501', NULL, 'the owner cannot queue a pending clip for another channel');

-- Owner of channel B -------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000001b1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT stream_id FROM public.vods$$,
  ARRAY['sw514-b-stream-1'], 'another channel''s owner reads only their own VODs');
SELECT results_eq($$SELECT viewer_count FROM public.stream_viewer_counts$$,
  ARRAY[21], 'another channel''s owner reads only their own viewer counts');
SELECT results_eq($$SELECT latest_follower ->> 'name' FROM public.stream_labels$$,
  ARRAY['follows-b'], 'another channel''s owner reads only their own stream labels');
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type LIKE 'sw514.%'$$,
  ARRAY['sw514.for-b'], 'another channel''s owner reads only their own system events');
SELECT results_eq($$SELECT clip_id FROM public.pending_clips$$,
  ARRAY['sw514-pending-b'], 'another channel''s owner reads only their own pending clips');
SELECT results_eq($$SELECT id FROM public.commands$$,
  ARRAY['51400000-0000-4000-8000-0000000001b4'::uuid], 'another channel''s owner reads only their own commands');

-- Signed in, no channel ----------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"51400000-0000-4000-8000-0000000001c1","role":"authenticated","aal":"aal1"}';

SELECT is_empty('SELECT 1 FROM public.vods', 'a user without a channel reads no VODs');
SELECT is_empty('SELECT 1 FROM public.stream_viewer_counts', 'a user without a channel reads no viewer counts');
SELECT is_empty('SELECT 1 FROM public.stream_labels', 'a user without a channel reads no stream labels');
SELECT is_empty('SELECT 1 FROM public.system_events', 'a user without a channel reads no system events, channel-less ones included');
SELECT is_empty('SELECT 1 FROM public.pending_clips', 'a user without a channel reads no pending clips');
SELECT is_empty('SELECT 1 FROM public.commands', 'a user without a channel reads no commands');
SELECT throws_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id) VALUES ('9514000001', '51400000-0000-4000-8000-0000000001d1')$$,
  '42501', NULL, 'a user without a channel cannot add a command');
SELECT is_empty(
  $$WITH u AS (UPDATE public.commands SET enabled = false RETURNING 1) SELECT * FROM u$$,
  'a user without a channel cannot change a command');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.commands RETURNING 1) SELECT * FROM d$$,
  'a user without a channel cannot delete a command');
SELECT throws_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('sw514-pending-planted', '9514000001')$$,
  '42501', NULL, 'a user without a channel cannot queue a pending clip');

-- A token that carries the service role claim keeps its read of system_events.
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT results_eq($$SELECT count(*)::int FROM public.system_events WHERE event_type LIKE 'sw514.%'$$,
  ARRAY[3], 'the service role claim reads every system event');
RESET ROLE;

-- Visitors -----------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.' || t, '42501', NULL, 'anon reads no ' || t)
  FROM unnest(ARRAY['vods', 'stream_viewer_counts', 'stream_labels', 'system_events', 'commands', 'pending_clips']) AS t;
RESET ROLE;

-- The service role ---------------------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT results_eq($$SELECT count(*)::int FROM public.vods WHERE stream_id LIKE 'sw514-%'$$,
  ARRAY[3], 'the service role reads every channel''s VODs');
SELECT results_eq($$SELECT count(*)::int FROM public.commands WHERE channel_id IN ('9514000001', '9514000002')$$,
  ARRAY[2], 'the service role reads every channel''s commands');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
