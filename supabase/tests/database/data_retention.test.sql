-- Data retention (20261222143000, extended in 20261222181000 and 20270225120000): purge_data_past_retention deletes or trims
-- what is past its period and keeps everything newer. Each table gets one row
-- just inside and one just past its period. Pending platform events stay.
-- stream_events has its own file (stream_events_retention.test.sql).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(31);

-- Access and schedule ------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.purge_data_past_retention(integer)', 'EXECUTE'), 'anon cannot run the purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_data_past_retention(integer)', 'EXECUTE'), 'authenticated cannot run the purge');
SELECT ok(NOT has_function_privilege('service_role', 'public.purge_data_past_retention(integer)', 'EXECUTE'), 'the service role cannot run the purge, only the job can');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-data-past-retention'$$, 'the job is scheduled');
SELECT is_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-backup-events'$$, 'the old backup events job is gone');

-- Fixtures -----------------------------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'retention-a@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000b1', 'retention-b@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000c1', 'retention-c@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000d1', 'retention-d@test.local', '{"provider":"email"}', '{}');

-- Sessions 1-4: the IP address. 5-9: the row. 2, 4, 6 and 8 never got an end time.
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('52000000-0000-4000-8000-0000000000e1', '52000000-0000-4000-8000-0000000000a1', 'swtest-retention');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, remote_ip, started_at, ended_at)
SELECT ('52000000-0000-4000-8000-00000000010' || n)::uuid, '52000000-0000-4000-8000-0000000000a1',
  '52000000-0000-4000-8000-0000000000e1', 'srt', '192.0.2.1', now() - s, now() - e
FROM (VALUES
  (1, interval '40 days', interval '29 days'),
  (2, interval '29 days', NULL),
  (3, interval '40 days', interval '31 days'),
  (4, interval '31 days', NULL),
  (5, interval '100 days', interval '89 days'),
  (6, interval '89 days', NULL),
  (7, interval '100 days', interval '91 days'),
  (8, interval '91 days', NULL),
  (9, interval '91 days', NULL)
) v(n, s, e);

-- Session 9 started 91 days ago and still sends stats.
INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, recorded_at, kbps) VALUES
  ('52000000-0000-4000-8000-000000000101', '52000000-0000-4000-8000-0000000000a1', 'srt', now() - interval '31 days', 31),
  ('52000000-0000-4000-8000-000000000101', '52000000-0000-4000-8000-0000000000a1', 'srt', now() - interval '29 days', 29),
  ('52000000-0000-4000-8000-000000000109', '52000000-0000-4000-8000-0000000000a1', 'srt', now(), 0);

INSERT INTO public.system_events (event_type, provider, created_at) VALUES
  ('swtest.past', 'system', now() - interval '31 days'),
  ('swtest.inside', 'system', now() - interval '29 days');

INSERT INTO public.platform_events (event_type, status, created_at) VALUES
  ('swtest.delivered_past', 'delivered', now() - interval '31 days'),
  ('swtest.delivered_inside', 'delivered', now() - interval '29 days'),
  ('swtest.skipped_past', 'skipped', now() - interval '31 days'),
  ('swtest.skipped_inside', 'skipped', now() - interval '29 days'),
  ('swtest.failed_past', 'failed', now() - interval '91 days'),
  ('swtest.failed_inside', 'failed', now() - interval '89 days'),
  ('swtest.pending_old', 'pending', now() - interval '2 years');

INSERT INTO public.alert_events (rule_id, env, event_type, created_at) VALUES
  ('swtest.past', 'dev', 'fired', now() - interval '91 days'),
  ('swtest.inside', 'dev', 'fired', now() - interval '89 days');

INSERT INTO public.backup_events (dedupe_key, event_type, occurred_at, severity, source, title, received_at) VALUES
  ('swtest-past', 'swtest', now() - interval '91 days', 'info', 'swtest', 'past', now() - interval '91 days'),
  ('swtest-inside', 'swtest', now() - interval '89 days', 'info', 'swtest', 'inside', now() - interval '89 days');

INSERT INTO public.discord_settings_audit (guild_id, section, changed_by_discord_id, created_at) VALUES
  ('952000000000000001', 'welcome', 'past', now() - interval '1 year 1 day'),
  ('952000000000000001', 'welcome', 'inside', now() - interval '1 year' + interval '1 day');

INSERT INTO public.admin_actions (actor_user_id, action, result, created_at) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'swtest.past', 'done', now() - interval '1 year 1 day'),
  ('52000000-0000-4000-8000-0000000000a1', 'swtest.inside', 'done', now() - interval '1 year' + interval '1 day');

INSERT INTO public.feedback (user_id, category, priority, title, description, created_at)
SELECT '52000000-0000-4000-8000-0000000000a1', c, p, t, 'Retention test feedback', d
FROM (SELECT (enum_range(NULL::public.feedback_category))[1] AS c, (enum_range(NULL::public.feedback_priority))[1] AS p) e,
  (VALUES ('swtest past', now() - interval '1 year 1 day'), ('swtest inside', now() - interval '1 year' + interval '1 day')) v(t, d);

INSERT INTO public.obs_beta_feedback (user_id, status, submitted_at, updated_at) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'submitted', now() - interval '1 year 1 day', now()),
  ('52000000-0000-4000-8000-0000000000b1', 'submitted', now() - interval '1 year' + interval '1 day', now()),
  ('52000000-0000-4000-8000-0000000000c1', 'draft', NULL, now() - interval '1 year 1 day'),
  ('52000000-0000-4000-8000-0000000000d1', 'draft', NULL, now() - interval '1 year' + interval '1 day');

INSERT INTO public.setup_blocker_responses (user_id, answer, details, answered_at) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'other', 'past details', now() - interval '1 year 1 day'),
  ('52000000-0000-4000-8000-0000000000b1', 'other', 'inside details', now() - interval '1 year' + interval '1 day');

INSERT INTO public.twitch_asset_cache (cache_key, payload, expires_at) VALUES
  ('swtest:past', '{}', now() - interval '25 hours'),
  ('swtest:limit', '{}', now() - interval '1 day'),
  ('swtest:inside', '{}', now() - interval '23 hours'),
  ('swtest:warm', '{}', now() + interval '1 hour');

-- Exactly at the limit: these stay until the next run.
INSERT INTO public.system_events (event_type, provider, created_at) VALUES
  ('swlimit.system', 'system', now() - interval '30 days');
INSERT INTO public.platform_events (event_type, status, created_at) VALUES
  ('swlimit.delivered', 'delivered', now() - interval '30 days'),
  ('swlimit.failed', 'failed', now() - interval '90 days');
INSERT INTO public.alert_events (rule_id, env, event_type, created_at) VALUES
  ('swlimit.alert', 'dev', 'fired', now() - interval '90 days');

-- A batch takes the oldest rows first and leaves the rest for the next run -------
SELECT lives_ok('SELECT public.purge_data_past_retention(1)', 'the purge runs');
SELECT is((SELECT count(*)::int FROM public.ingest_sessions WHERE user_id = '52000000-0000-4000-8000-0000000000a1'), 8,
  'a batch of one deletes one session');
SELECT is_empty($$SELECT 1 FROM public.platform_events WHERE event_type = 'swtest.failed_past'$$, 'a batch starts with the oldest row');
SELECT isnt_empty($$SELECT 1 FROM public.platform_events WHERE event_type = 'swtest.delivered_past'$$, 'the rest waits for the next run');

SELECT lives_ok('SELECT public.purge_data_past_retention()', 'the next run takes the rest');

-- Exactly at the limit -------------------------------------------------------------
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type LIKE 'swlimit.%'
  UNION ALL SELECT event_type FROM public.platform_events WHERE event_type LIKE 'swlimit.%'
  UNION ALL SELECT rule_id FROM public.alert_events WHERE rule_id LIKE 'swlimit.%' ORDER BY 1$$,
  ARRAY['swlimit.alert', 'swlimit.delivered', 'swlimit.failed', 'swlimit.system'], 'a row exactly at its period stays');

-- 1 day --------------------------------------------------------------------------
SELECT results_eq($$SELECT cache_key FROM public.twitch_asset_cache WHERE cache_key LIKE 'swtest:%' ORDER BY expires_at$$,
  ARRAY['swtest:limit', 'swtest:inside', 'swtest:warm'], 'twitch_asset_cache: 1 day after it expired');

-- 30 days ------------------------------------------------------------------------
SELECT results_eq($$SELECT right(id::text, 1) FROM public.ingest_sessions
  WHERE user_id = '52000000-0000-4000-8000-0000000000a1' AND remote_ip IS NOT NULL ORDER BY id$$,
  ARRAY['1', '2'], 'ingest_sessions: the IP address stays for 30 days after the end, or the start without one');
SELECT results_eq($$SELECT kbps FROM public.ingest_session_stats
  WHERE session_id = '52000000-0000-4000-8000-000000000101'$$,
  ARRAY[29], 'ingest_session_stats: 30 days');
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type LIKE 'swtest.%'$$,
  ARRAY['swtest.inside'], 'system_events: 30 days');
SELECT results_eq($$SELECT event_type FROM public.platform_events WHERE event_type LIKE 'swtest.delivered%'$$,
  ARRAY['swtest.delivered_inside'], 'platform_events, delivered: 30 days');
SELECT results_eq($$SELECT event_type FROM public.platform_events WHERE event_type LIKE 'swtest.skipped%'$$,
  ARRAY['swtest.skipped_inside'], 'platform_events, skipped: 30 days');

-- 90 days ------------------------------------------------------------------------
SELECT results_eq($$SELECT event_type FROM public.platform_events WHERE event_type LIKE 'swtest.failed%'$$,
  ARRAY['swtest.failed_inside'], 'platform_events, failed: 90 days');
SELECT isnt_empty($$SELECT 1 FROM public.platform_events WHERE event_type = 'swtest.pending_old'$$,
  'platform_events, pending: never deleted');
SELECT results_eq($$SELECT right(id::text, 1) FROM public.ingest_sessions
  WHERE user_id = '52000000-0000-4000-8000-0000000000a1' AND id::text NOT LIKE '%9' ORDER BY id$$,
  ARRAY['1', '2', '3', '4', '5', '6'], 'ingest_sessions: 90 days after the end, or the start without one');
SELECT isnt_empty($$SELECT 1 FROM public.ingest_sessions WHERE id = '52000000-0000-4000-8000-000000000109'$$,
  'ingest_sessions: a session that still sends stats stays');
SELECT results_eq($$SELECT rule_id FROM public.alert_events WHERE rule_id LIKE 'swtest.%'$$,
  ARRAY['swtest.inside'], 'alert_events: 90 days');
SELECT results_eq($$SELECT title FROM public.backup_events WHERE source = 'swtest'$$,
  ARRAY['inside'], 'backup_events: 90 days');

-- 1 year -------------------------------------------------------------------------
SELECT results_eq($$SELECT changed_by_discord_id FROM public.discord_settings_audit WHERE guild_id = '952000000000000001'$$,
  ARRAY['inside'], 'discord_settings_audit: 1 year');
SELECT results_eq($$SELECT action FROM public.admin_actions WHERE action LIKE 'swtest.%'$$,
  ARRAY['swtest.inside'], 'admin_actions: 1 year');
SELECT results_eq($$SELECT title FROM public.feedback WHERE title LIKE 'swtest%'$$,
  ARRAY['swtest inside'], 'feedback: 1 year');
SELECT results_eq($$SELECT right(user_id::text, 2) FROM public.obs_beta_feedback WHERE user_id::text LIKE '52000000-%' ORDER BY user_id$$,
  ARRAY['b1', 'd1'], 'obs_beta_feedback: 1 year after sending, a draft after its last change');
SELECT results_eq($$SELECT details FROM public.setup_blocker_responses WHERE user_id::text LIKE '52000000-%' ORDER BY user_id$$,
  ARRAY[NULL, 'inside details'], 'setup_blocker_responses: typed text goes after 1 year');
SELECT results_eq($$SELECT answer FROM public.setup_blocker_responses WHERE user_id::text LIKE '52000000-%'$$,
  ARRAY['other', 'other'], 'setup_blocker_responses: the row and its chosen answer stay');

-- Rows without a stored date --------------------------------------------------------
SELECT is_empty($$SELECT table_name || '.' || column_name FROM information_schema.columns
  WHERE table_schema = 'public' AND is_nullable = 'YES' AND (table_name, column_name) IN (
    ('stream_events', 'created_at'), ('twitch_asset_cache', 'expires_at'), ('system_events', 'created_at'),
    ('platform_events', 'created_at'), ('alert_events', 'created_at'), ('backup_events', 'received_at'),
    ('discord_settings_audit', 'created_at'), ('admin_actions', 'created_at'), ('feedback', 'created_at'), ('obs_beta_feedback', 'updated_at'),
    ('ingest_sessions', 'started_at'), ('ingest_session_stats', 'recorded_at'))$$,
  'the dates the purge counts from are required, so no row is kept for lack of one');

SELECT is((SELECT sum(value::int)::int FROM jsonb_each_text(public.purge_data_past_retention())), 0, 'a run with nothing past its period changes nothing');

SELECT * FROM finish();
ROLLBACK;
