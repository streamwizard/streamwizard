-- purge_ingest_session_stats deletes stats rows older than 30 days, keeps the
-- rest, and is service role only (SW-545, 20261208233000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(10);

SELECT has_index('public', 'ingest_session_stats', 'ingest_session_stats_recorded_at_idx', 'purge index exists');
SELECT has_index('public', 'ingest_session_stats', 'ingest_session_stats_session_id_idx', 'session index stays');
SELECT has_index('public', 'ingest_session_stats', 'ingest_session_stats_user_id_idx', 'user index stays');

SELECT ok(NOT has_function_privilege('anon', 'public.purge_ingest_session_stats(integer)', 'EXECUTE'), 'anon cannot purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_ingest_session_stats(integer)', 'EXECUTE'), 'authenticated cannot purge');
SELECT ok(has_function_privilege('service_role', 'public.purge_ingest_session_stats(integer)', 'EXECUTE'), 'service role can purge');
SELECT ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-ingest-session-stats'), 'purge job is scheduled');

-- The counts below must see only this test's rows (rolled back at the end).
DELETE FROM public.ingest_session_stats;

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54500000-0000-4000-8000-000000000001', 'sw545-stats@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9545000001","nickname":"sw545_stats"}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key)
VALUES ('54500000-0000-4000-8000-000000000002', '54500000-0000-4000-8000-000000000001', 'sw545-stream-key');
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol)
VALUES ('54500000-0000-4000-8000-0000000000a1', '54500000-0000-4000-8000-000000000001',
        '54500000-0000-4000-8000-000000000002', 'srt');
INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, recorded_at, kbps)
SELECT '54500000-0000-4000-8000-0000000000a1', '54500000-0000-4000-8000-000000000001', 'srt', t, 1000
FROM (VALUES (now() - interval '40 days'), (now() - interval '31 days'), (now() - interval '31 days'),
             (now() - interval '29 days'), (now())) AS v(t);

SELECT is(public.purge_ingest_session_stats(2), 2, 'a run deletes at most p_batch rows');
SELECT is(public.purge_ingest_session_stats(), 1, 'the next run deletes the last old row');
SELECT is((SELECT count(*)::int FROM public.ingest_session_stats
           WHERE session_id = '54500000-0000-4000-8000-0000000000a1'), 2, 'rows from the last 30 days stay');

SELECT * FROM finish();
ROLLBACK;
