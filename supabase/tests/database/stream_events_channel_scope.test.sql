-- stream_events is written by the server only, an event belongs to a stream of
-- its own channel, and a user reads the live status of their own channel
-- (20261231120100). A read uses the index on the channel (20270222100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(20);

-- Fixtures: two channels, one stream each -------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e100000-0000-4000-8000-0000000000a1', 'sw-events-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9530001001","nickname":"sw_events_a"}'),
  ('5e100000-0000-4000-8000-0000000000b1', 'sw-events-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9530001002","nickname":"sw_events_b"}');
INSERT INTO public.vods (stream_id, video_id, broadcaster_id) VALUES
  ('sw-events-stream-a', 'sw-events-video-a', '9530001001'),
  ('sw-events-stream-b', 'sw-events-video-b', '9530001002');
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, is_live, stream_id) VALUES
  ('9530001001', 'sw_events_a', true, 'sw-events-stream-a'),
  ('9530001002', 'sw_events_b', true, 'sw-events-stream-b');
INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id, event_data) VALUES
  ('channel.follow', 'twitch', '9530001001', 'sw-events-stream-a', '{"user_name":"FollowsA"}'),
  ('channel.follow', 'twitch', '9530001002', 'sw-events-stream-b', '{"user_name":"FollowsB"}');

-- The plan of a query, one row per line.
CREATE FUNCTION pg_temp.plan_of(query text) RETURNS SETOF text LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY EXECUTE 'EXPLAIN (COSTS OFF) ' || query;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

-- Grants -----------------------------------------------------------------------------
SELECT ok(NOT has_table_privilege('authenticated', 'public.stream_events', 'INSERT, UPDATE, DELETE'),
  'signed-in users hold no write privilege on stream_events');
SELECT ok(has_table_privilege('authenticated', 'public.stream_events', 'SELECT'),
  'signed-in users still read stream_events');
SELECT is_empty($$SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'stream_events' AND cmd <> 'SELECT'$$,
  'stream_events has no write policy');

-- Channel A's owner ------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5e100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT event_data->>'user_name' FROM public.stream_events$$, ARRAY['FollowsA'],
  'the owner reads their own channel''s events and no others');
SET LOCAL enable_seqscan = off;
SELECT isnt_empty($$SELECT 1 FROM pg_temp.plan_of('SELECT * FROM public.stream_events') AS line
    WHERE line LIKE '%Index Cond: (broadcaster_id = %'$$,
  'reading events without a filter finds them through the index on the channel');
RESET enable_seqscan;
SELECT results_eq($$SELECT stream_id FROM public.broadcaster_live_status$$, ARRAY['sw-events-stream-a'],
  'the owner reads their own live status and no others');
SELECT throws_ok(
  $$INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id, event_data)
    VALUES ('channel.follow', 'twitch', '9530001001', 'sw-events-stream-a', '{}')$$,
  '42501', NULL, 'the owner cannot insert an event, even for their own channel');
SELECT throws_ok($$UPDATE public.stream_events SET event_data = '{}'$$,
  '42501', NULL, 'the owner cannot edit an event');
SELECT throws_ok($$DELETE FROM public.stream_events$$,
  '42501', NULL, 'the owner cannot delete an event');
SELECT is_empty(
  $$WITH u AS (UPDATE public.broadcaster_live_status SET is_live = false RETURNING 1) SELECT * FROM u$$,
  'the owner cannot change live status');

-- Signed in, no channel ----------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"5e100000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.stream_events', 'a user without a channel reads no events');

-- Signed out ---------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok($$SELECT 1 FROM public.stream_events$$, '42501', NULL, 'anon cannot read stream events');
SELECT throws_ok($$SELECT 1 FROM public.broadcaster_live_status$$, '42501', NULL, 'anon cannot read live status');

-- The server ---------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';

SELECT lives_ok(
  $$INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id, event_data)
    VALUES ('channel.cheer', 'twitch', '9530001001', 'sw-events-stream-a', '{"user_name":"CheersA"}')$$,
  'the server logs an event on a channel''s own stream');
SELECT throws_ok(
  $$INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id, event_data)
    VALUES ('channel.cheer', 'twitch', '9530001001', 'sw-events-stream-b', '{}')$$,
  '23503', NULL, 'an event cannot point at another channel''s stream');
SELECT throws_ok(
  $$UPDATE public.stream_events SET stream_id = 'sw-events-stream-b' WHERE broadcaster_id = '9530001001'$$,
  '23503', NULL, 'an event cannot be moved to another channel''s stream');
SELECT results_eq($$SELECT count(*)::int FROM public.broadcaster_live_status WHERE broadcaster_id IN ('9530001001', '9530001002')$$,
  ARRAY[2], 'the server reads every channel''s live status');

-- Deleting a stream, and an account ------------------------------------------------------
RESET ROLE;
SELECT lives_ok($$DELETE FROM public.vods WHERE stream_id = 'sw-events-stream-b'$$,
  'a stream with events can be deleted');
SELECT is_empty($$SELECT 1 FROM public.stream_events WHERE broadcaster_id = '9530001002'$$,
  'and its events go with it');
SELECT lives_ok($$SELECT public.delete_user_data('5e100000-0000-4000-8000-0000000000a1')$$,
  'an account with streams and events can be deleted');

SELECT * FROM finish();
ROLLBACK;
