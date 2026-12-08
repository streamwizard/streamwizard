-- purge_retention deletes rows past their retention period (nulls IPs) and
-- keeps the rest; close_stale_ingest_sessions ends sessions nobody will end
-- (SW-541, 20261208140000). Both are service role only.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(28);

-- Grants -----------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.purge_retention(integer)', 'EXECUTE'), 'anon cannot purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_retention(integer)', 'EXECUTE'), 'authenticated cannot purge');
SELECT ok(NOT has_function_privilege('anon', 'public.close_stale_ingest_sessions()', 'EXECUTE'), 'anon cannot close sessions');
SELECT ok(NOT has_function_privilege('authenticated', 'public.close_stale_ingest_sessions()', 'EXECUTE'), 'authenticated cannot close sessions');
SELECT ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-retention'), 'purge job is scheduled');
SELECT ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'close-stale-ingest-sessions'), 'close job is scheduled');

-- Fixtures ---------------------------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54100000-0000-4000-8000-000000000001', 'sw541-retention@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9541000001","nickname":"sw541_retention"}');
INSERT INTO public.vods (stream_id, broadcaster_id) VALUES ('sw541-stream', '9541000001');

INSERT INTO public.system_events (provider, event_type, created_at) VALUES
  ('system', 'sw541.batch', now() - interval '40 days'),
  ('system', 'sw541.batch', now() - interval '40 days'),
  ('system', 'sw541.old', now() - interval '31 days'),
  ('system', 'sw541.new', now() - interval '29 days');

INSERT INTO public.platform_events (event_type, status, created_at) VALUES
  ('retention_test.delivered_old', 'delivered', now() - interval '31 days'),
  ('retention_test.skipped_old', 'skipped', now() - interval '31 days'),
  ('retention_test.delivered_new', 'delivered', now() - interval '29 days'),
  ('retention_test.failed_mid', 'failed', now() - interval '60 days'),
  ('retention_test.failed_old', 'failed', now() - interval '91 days'),
  ('retention_test.pending_old', 'pending', now() - interval '200 days');

INSERT INTO public.stream_events (provider, event_type, broadcaster_id, stream_id, created_at) VALUES
  ('twitch', 'sw541.old', '9541000001', 'sw541-stream', now() - interval '91 days'),
  ('twitch', 'sw541.new', '9541000001', 'sw541-stream', now() - interval '89 days');
INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, offset_seconds, viewer_count, recorded_at) VALUES
  ('sw541-stream', '9541000001', 1, 541, now() - interval '91 days'),
  ('sw541-stream', '9541000001', 2, 542, now() - interval '89 days');

INSERT INTO public.alert_events (rule_id, env, event_type, created_at) VALUES
  ('sw541.old', 'dev', 'fired', now() - interval '91 days'),
  ('sw541.new', 'dev', 'fired', now() - interval '89 days');

INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id, joined_at, left_at) VALUES
  ('sw541-guild', 'old', 'c', now() - interval '92 days', now() - interval '91 days'),
  ('sw541-guild', 'new', 'c', now() - interval '90 days', now() - interval '89 days'),
  ('sw541-guild', 'open', 'c', now() - interval '200 days', NULL);
INSERT INTO public.discord_settings_audit (guild_id, section, action, created_at) VALUES
  ('sw541-guild-old', 'welcome', 'update', now() - interval '366 days'),
  ('sw541-guild-new', 'welcome', 'update', now() - interval '364 days');
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date) VALUES
  ('sw541-guild', 'old', current_date - interval '2 years 1 day'),
  ('sw541-guild', 'new', current_date - interval '2 years' + interval '1 day');

INSERT INTO public.twitch_asset_cache (cache_key, payload, expires_at) VALUES
  ('sw541-old', '{}', now() - interval '25 hours'),
  ('sw541-recent', '{}', now() - interval '23 hours');

INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('54100000-0000-4000-8000-000000000002', '54100000-0000-4000-8000-000000000001', 'sw541-stream-key');
INSERT INTO public.ingest_nodes (id, name) VALUES ('54100000-0000-4000-8000-000000000003', 'sw541-node');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, remote_ip, node_id, started_at, ended_at) VALUES
  -- IP retention
  ('54100000-0000-4000-8000-0000000000a1', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', '192.0.2.1', '54100000-0000-4000-8000-000000000003', now() - interval '41 days', now() - interval '31 days'),
  ('54100000-0000-4000-8000-0000000000a2', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', '192.0.2.2', '54100000-0000-4000-8000-000000000003', now() - interval '30 days', now() - interval '29 days'),
  -- stale sessions
  ('54100000-0000-4000-8000-0000000000b1', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, NULL, now() - interval '2 hours', NULL),
  ('54100000-0000-4000-8000-0000000000b2', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, '54100000-0000-4000-8000-000000000003', now() - interval '2 hours', NULL),
  ('54100000-0000-4000-8000-0000000000b3', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, '54100000-0000-4000-8000-000000000003', now() - interval '2 hours', NULL),
  ('54100000-0000-4000-8000-0000000000b4', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, '54100000-0000-4000-8000-000000000003', now() - interval '5 minutes', NULL),
  ('54100000-0000-4000-8000-0000000000b5', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, NULL, now() - interval '5 minutes', NULL),
  ('54100000-0000-4000-8000-0000000000b6', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, '54100000-0000-4000-8000-000000000003', now() - interval '2 hours', NULL),
  ('54100000-0000-4000-8000-0000000000b7', '54100000-0000-4000-8000-000000000001', '54100000-0000-4000-8000-000000000002', 'srt', NULL, '54100000-0000-4000-8000-000000000003', now() - interval '2 hours', NULL);
INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, recorded_at) VALUES
  ('54100000-0000-4000-8000-0000000000b2', '54100000-0000-4000-8000-000000000001', 'srt', now() - interval '2 minutes'),
  ('54100000-0000-4000-8000-0000000000b3', '54100000-0000-4000-8000-000000000001', 'srt', now() - interval '100 minutes'),
  ('54100000-0000-4000-8000-0000000000b3', '54100000-0000-4000-8000-000000000001', 'srt', now() - interval '70 minutes'),
  ('54100000-0000-4000-8000-0000000000b7', '54100000-0000-4000-8000-000000000001', 'srt', now() - interval '45 minutes');

-- Batch limit --------------------------------------------------------------------
SELECT is((public.purge_retention(1) ->> 'system_events')::int, 1, 'one run deletes at most p_batch rows per table');

-- Purge ---------------------------------------------------------------------------
SELECT public.purge_retention();

SELECT is((SELECT count(*)::int FROM public.system_events WHERE event_type LIKE 'sw541.%'), 1, 'system_events: only the row younger than 30 days stays');
SELECT is(
  (SELECT array_agg(event_type ORDER BY event_type) FROM public.platform_events WHERE event_type LIKE 'retention\_test.%'),
  ARRAY['retention_test.delivered_new', 'retention_test.failed_mid', 'retention_test.pending_old'],
  'platform_events: delivered/skipped go at 30 days, failed at 90, pending never');
SELECT is((SELECT array_agg(event_type) FROM public.stream_events WHERE event_type LIKE 'sw541.%'), ARRAY['sw541.new'], 'stream_events: 90 days');
SELECT is((SELECT array_agg(offset_seconds) FROM public.stream_viewer_counts WHERE stream_id = 'sw541-stream'), ARRAY[2], 'stream_viewer_counts: 90 days');
SELECT is((SELECT array_agg(rule_id) FROM public.alert_events WHERE rule_id LIKE 'sw541.%'), ARRAY['sw541.new'], 'alert_events: 90 days');
SELECT is((SELECT array_agg(user_id ORDER BY user_id) FROM public.discord_voice_sessions WHERE guild_id = 'sw541-guild'), ARRAY['new', 'open'], 'discord_voice_sessions: 90 days after leaving, open ones stay');
SELECT is((SELECT array_agg(guild_id) FROM public.discord_settings_audit WHERE guild_id LIKE 'sw541-%'), ARRAY['sw541-guild-new'], 'discord_settings_audit: 1 year');
SELECT is((SELECT array_agg(user_id) FROM public.discord_daily_activity WHERE guild_id = 'sw541-guild'), ARRAY['new'], 'discord_daily_activity: 2 years');
SELECT is((SELECT array_agg(cache_key) FROM public.twitch_asset_cache WHERE cache_key LIKE 'sw541-%'), ARRAY['sw541-recent'], 'twitch_asset_cache: 1 day after expiry');
SELECT is((SELECT remote_ip FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000a1'), NULL, 'remote_ip nulled 30 days after the session ended');
SELECT is((SELECT host(remote_ip) FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000a2'), '192.0.2.2', 'recent remote_ip kept');
SELECT ok(EXISTS (SELECT 1 FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000a1'), 'the ingest session row itself stays');

-- Stale ingest sessions -------------------------------------------------------------
SELECT is(public.close_stale_ingest_sessions(), 3, 'closes the three stale sessions');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b1'),
          (SELECT started_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b1'),
          'node deleted, no stats: closed at its start');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b2'), NULL, 'stats 2 minutes ago: still live');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b3'),
          (SELECT max(recorded_at) FROM public.ingest_session_stats WHERE session_id = '54100000-0000-4000-8000-0000000000b3'),
          'stats stopped 70 minutes ago: closed at the last stats row');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b4'), NULL, 'started 5 minutes ago without stats yet: still open');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b5'), NULL, 'node gone but started 5 minutes ago: still open');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b6'),
          (SELECT started_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b6'),
          'node alive but never sent stats in two hours: closed at its start');
SELECT is((SELECT ended_at FROM public.ingest_sessions WHERE id = '54100000-0000-4000-8000-0000000000b7'), NULL, 'no stats for 45 minutes (an outage): still open');
SELECT is(public.close_stale_ingest_sessions(), 0, 'a second run closes nothing');

SELECT * FROM finish();
ROLLBACK;
