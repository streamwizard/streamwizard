-- SW-540 (20261208210000): channel ownership policies compare against
-- get_user_twitch_ids() once per statement, stream_events has no dead
-- service_role branches, user_subscriptions has one SELECT policy.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(18);

-- Lint: no policy calls auth.uid() or user_owns_channel() per row.
SELECT is_empty($$
  SELECT tablename || '.' || policyname FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename NOT LIKE 'smp\_%' AND tablename NOT LIKE 'minecraft\_%'
    AND tablename NOT IN ('system_events')
    AND (coalesce(qual, '') || coalesce(with_check, '')) ~ 'user_owns_channel\('
$$, 'no policy calls user_owns_channel() per row');
SELECT is_empty($$
  SELECT tablename || '.' || policyname FROM pg_policies
  WHERE schemaname = 'public'
    AND regexp_replace(coalesce(qual, '') || coalesce(with_check, ''), '\(\s*SELECT auth\.uid\(\) AS uid\)', '', 'g') ~ 'auth\.uid\(\)'
$$, 'every auth.uid() in a policy is wrapped in a select');

-- Two Twitch streamers (the signup trigger writes integrations_twitch) and an admin.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54000000-0000-4000-8000-0000000000a1', 'sw540-a@test.local', '{"provider":"twitch"}', '{"provider_id":"9540000001","nickname":"sw540_a"}'),
  ('54000000-0000-4000-8000-0000000000b1', 'sw540-b@test.local', '{"provider":"twitch"}', '{"provider_id":"9540000002","nickname":"sw540_b"}'),
  ('54000000-0000-4000-8000-0000000000c1', 'sw540-admin@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('54000000-0000-4000-8000-0000000000c1', 'admin');
INSERT INTO public.vods (broadcaster_id, stream_id) VALUES
  ('9540000001', 'sw540-stream-a'), ('9540000002', 'sw540-stream-b');
INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id) VALUES
  ('channel.cheer', 'twitch', '9540000001', 'sw540-stream-a'),
  ('channel.cheer', 'twitch', '9540000002', 'sw540-stream-b');
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('54000000-0000-4000-8000-0000000000a1', 'ingest_server_basic', 'active'),
  ('54000000-0000-4000-8000-0000000000b1', 'ingest_server_basic', 'active');

-- Streamer A ---------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT stream_id FROM public.stream_events WHERE stream_id LIKE 'sw540-%'$$,
  ARRAY['sw540-stream-a'], 'a streamer reads only their own stream events');
SELECT results_eq($$SELECT stream_id FROM public.vods WHERE stream_id LIKE 'sw540-%'$$,
  ARRAY['sw540-stream-a'], 'a streamer reads only their own vods');
SELECT lives_ok($$INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id) VALUES ('channel.follow', 'twitch', '9540000001', 'sw540-stream-a')$$,
  'a streamer inserts an event for their own channel');
SELECT throws_ok($$INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id) VALUES ('channel.follow', 'twitch', '9540000002', 'sw540-stream-b')$$,
  '42501', NULL, 'a streamer cannot insert an event for another channel');
SELECT results_eq($$WITH u AS (UPDATE public.stream_events SET status = 'completed' WHERE stream_id LIKE 'sw540-%' RETURNING stream_id) SELECT DISTINCT stream_id FROM u$$,
  ARRAY['sw540-stream-a'], 'a streamer updates only their own events');
SELECT is_empty($$WITH d AS (DELETE FROM public.stream_events WHERE stream_id LIKE 'sw540-%' RETURNING 1) SELECT * FROM d$$,
  'a streamer cannot delete stream events');

SELECT results_eq($$SELECT user_id::text FROM public.user_subscriptions WHERE user_id::text LIKE '54000000-%'$$,
  ARRAY['54000000-0000-4000-8000-0000000000a1'], 'a user reads only their own subscriptions');
SELECT throws_ok($$INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('54000000-0000-4000-8000-0000000000a1', 'ingest_server_pro', 'canceled')$$,
  '42501', NULL, 'a user cannot grant themselves a subscription');
SELECT is_empty($$WITH u AS (UPDATE public.user_subscriptions SET status = 'canceled' WHERE user_id::text LIKE '54000000-%' RETURNING 1) SELECT * FROM u$$,
  'a user cannot change subscriptions');

-- Anonymous -----------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';

SELECT throws_ok($$SELECT 1 FROM public.stream_events WHERE stream_id LIKE 'sw540-%'$$, '42501', NULL, 'anon reads no stream events');
SELECT throws_ok($$SELECT 1 FROM public.user_subscriptions WHERE user_id::text LIKE '54000000-%'$$, '42501', NULL, 'anon reads no subscriptions');

-- Admin without TOTP (aal1) is a normal user -------------------------------------------
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54000000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';

SELECT is_empty($$SELECT 1 FROM public.user_subscriptions WHERE user_id::text LIKE '54000000-%'$$,
  'an aal1 admin reads no other subscriptions');

-- Admin with TOTP (aal2) --------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"54000000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal2"}';

SELECT results_eq($$SELECT count(*)::int FROM public.user_subscriptions WHERE user_id::text LIKE '54000000-%'$$,
  ARRAY[2], 'an aal2 admin reads every subscription');
SELECT lives_ok($$INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('54000000-0000-4000-8000-0000000000b1', 'ingest_server_pro', 'canceled')$$,
  'an aal2 admin grants a subscription');
SELECT results_eq($$WITH u AS (UPDATE public.user_subscriptions SET status = 'canceled' WHERE user_id::text LIKE '54000000-%' RETURNING 1) SELECT count(*)::int FROM u$$,
  ARRAY[3], 'an aal2 admin updates subscriptions');
SELECT results_eq($$WITH d AS (DELETE FROM public.user_subscriptions WHERE user_id::text LIKE '54000000-%' RETURNING 1) SELECT count(*)::int FROM d$$,
  ARRAY[3], 'an aal2 admin deletes subscriptions');

SELECT * FROM finish();
ROLLBACK;
