-- stream_events retention (GDPR F1): free text is cleared after 30 days
-- (20261216210000) and rows are deleted after 180 days, by the shared purge
-- since 20261222181000 (its access is in data_retention.test.sql).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

-- Grants and jobs -----------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.purge_stream_event_text()', 'EXECUTE'), 'anon cannot purge event text');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_stream_event_text()', 'EXECUTE'), 'authenticated cannot purge event text');
SELECT hasnt_function('public', 'purge_old_stream_events', 'the old row purge is gone');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-stream-event-text'$$, 'the text purge is scheduled');
SELECT is_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-stream-events'$$, 'the old row purge job is gone');

-- Fixtures: one channel, one stream ------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5f100000-0000-4000-8000-0000000000a1', 'swf1-retention@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9510001001","nickname":"swf1_retention"}');
INSERT INTO public.vods (stream_id, video_id, broadcaster_id) VALUES ('swf1-stream', 'swf1-video', '9510001001');

INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id, event_data, created_at) VALUES
  ('channel.cheer', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"OldCheer","bits":100,"message":"Cheer100 hi"}', now() - interval '31 days'),
  ('channel.subscription.message', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"OldResub","cumulative_months":5,"message":{"text":"five!"}}', now() - interval '31 days'),
  ('channel.channel_points_custom_reward_redemption.add', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"OldRedeem","user_input":"play it","reward":{"title":"Song","cost":100}}', now() - interval '31 days'),
  ('channel.ban', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"OldBan","reason":"spam","is_permanent":true}', now() - interval '31 days'),
  ('channel.cheer', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"NewCheer","bits":50,"message":"Cheer50 yo"}', now() - interval '29 days'),
  ('channel.follow', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"OldFollow"}', now() - interval '181 days'),
  ('channel.follow', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"LimitFollow"}', now() - interval '180 days'),
  ('channel.follow', 'twitch', '9510001001', 'swf1-stream',
   '{"user_name":"RecentFollow"}', now() - interval '179 days');

-- Text purge (as the service role, like pg_cron's caller would) ---------------------
SET LOCAL ROLE service_role;
SELECT public.purge_stream_event_text();
RESET ROLE;

SELECT results_eq(
  $$SELECT event_data->>'user_name', event_data ? 'message', event_data ? 'user_input', event_data ? 'reason', (event_data->>'text_purged')::boolean
    FROM public.stream_events
    WHERE broadcaster_id = '9510001001' AND event_data->>'user_name' LIKE 'Old%' AND event_type <> 'channel.follow'
    ORDER BY event_data->>'user_name'$$,
  $$VALUES ('OldBan', false, false, false, true),
           ('OldCheer', false, false, false, true),
           ('OldRedeem', false, false, false, true),
           ('OldResub', false, false, false, true)$$,
  'text older than 30 days is cleared and the row is marked');
SELECT is((SELECT (event_data->>'bits')::int FROM public.stream_events WHERE event_data->>'user_name' = 'OldCheer'), 100,
  'the rest of the payload stays');
SELECT is((SELECT event_data->'reward'->>'title' FROM public.stream_events WHERE event_data->>'user_name' = 'OldRedeem'), 'Song',
  'the reward stays');
SELECT is((SELECT event_data->>'message' FROM public.stream_events WHERE event_data->>'user_name' = 'NewCheer'), 'Cheer50 yo',
  'text younger than 30 days stays');
SELECT ok((SELECT NOT (event_data ? 'text_purged') FROM public.stream_events WHERE event_data->>'user_name' = 'OldFollow'),
  'event types without free text are left alone');

SET LOCAL ROLE service_role;
SELECT is(
  (SELECT count(*)::int FROM public.stream_events WHERE broadcaster_id = '9510001001' AND (event_data->>'text_purged')::boolean),
  4, 'four rows were purged');
SELECT public.purge_stream_event_text();
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM public.stream_events WHERE broadcaster_id = '9510001001' AND (event_data->>'text_purged')::boolean),
  4, 'a second run changes nothing');

-- Row purge ---------------------------------------------------------------------------
SELECT public.purge_data_past_retention();

SELECT results_eq(
  $$SELECT event_data->>'user_name' FROM public.stream_events
    WHERE broadcaster_id = '9510001001' AND event_type = 'channel.follow' ORDER BY created_at$$,
  ARRAY['LimitFollow', 'RecentFollow'], 'rows older than 180 days are deleted; one of exactly 180 days and younger ones stay');
SELECT is((SELECT count(*)::int FROM public.stream_events WHERE broadcaster_id = '9510001001' AND event_type <> 'channel.follow'), 5,
  'rows of 31 days stay after their text is cleared');

SELECT * FROM finish();
ROLLBACK;
