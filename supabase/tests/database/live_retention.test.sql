-- purge_live_retention deletes live sessions 30 days after they expired and
-- clears plugin instance addresses 30 days after the last use (20270227100400).
-- Only the job runs it. obs_plugin_sessions.test.sql has the plugin sessions.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

SELECT ok(NOT has_function_privilege('anon', 'public.purge_live_retention(integer)', 'EXECUTE'), 'anon cannot purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_live_retention(integer)', 'EXECUTE'), 'authenticated cannot purge');
SELECT ok(NOT has_function_privilege('service_role', 'public.purge_live_retention(integer)', 'EXECUTE'), 'the service role cannot purge, only the job can');
SELECT is((SELECT command FROM cron.job WHERE jobname = 'purge-live-retention'),
  ' SELECT public.purge_live_retention(); ', 'the job runs the purge');

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54100000-0000-4000-8000-000000000101', 'live-retention@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('54100000-0000-4000-8000-000000000102', '54100000-0000-4000-8000-000000000101', repeat('a', 64), 'aaaaaaaa');
INSERT INTO public.live_sessions (id, wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_at, expires_at, created_ip) VALUES
  ('54100000-0000-4000-8000-0000000001a1', '541000000000a001', '54100000-0000-4000-8000-000000000101', '54100000-0000-4000-8000-000000000102', 'ct', 'iv', 'tag', 1,
   now() - interval '32 days', now() - interval '31 days', '192.0.2.1'),
  ('54100000-0000-4000-8000-0000000001a2', '541000000000a002', '54100000-0000-4000-8000-000000000101', '54100000-0000-4000-8000-000000000102', 'ct', 'iv', 'tag', 1,
   now() - interval '30 days', now() - interval '29 days', '192.0.2.2'),
  ('54100000-0000-4000-8000-0000000001a3', '541000000000a003', '54100000-0000-4000-8000-000000000101', '54100000-0000-4000-8000-000000000102', 'ct', 'iv', 'tag', 1,
   now() - interval '32 days', now() - interval '31 days', '192.0.2.3');
INSERT INTO public.ingest_sessions (user_id, key_id, protocol, live_session_id) VALUES
  ('54100000-0000-4000-8000-000000000101', '54100000-0000-4000-8000-000000000102', 'swl', '54100000-0000-4000-8000-0000000001a1');
INSERT INTO public.obs_plugin_instances (id, user_id, kind, name, token_hash, created_at, last_used_at, last_ip) VALUES
  ('54100000-0000-4000-8000-0000000001b1', '54100000-0000-4000-8000-000000000101', 'home', 'old', repeat('5', 64), now() - interval '60 days', now() - interval '31 days', '192.0.2.10'),
  ('54100000-0000-4000-8000-0000000001b2', '54100000-0000-4000-8000-000000000101', 'home', 'new', repeat('6', 64), now() - interval '60 days', now() - interval '29 days', '192.0.2.11');

SELECT is((public.purge_live_retention(1) ->> 'live_sessions')::int, 1, 'one run deletes at most p_batch sessions');
SELECT public.purge_live_retention();

SELECT is((SELECT array_agg(wire_id) FROM public.live_sessions WHERE user_id = '54100000-0000-4000-8000-000000000101'),
          ARRAY['541000000000a002'], 'live_sessions: deleted 30 days after expiry');
SELECT is((SELECT last_ip FROM public.obs_plugin_instances WHERE id = '54100000-0000-4000-8000-0000000001b1'), NULL, 'last_ip cleared 30 days after the last use');
SELECT is((SELECT host(last_ip) FROM public.obs_plugin_instances WHERE id = '54100000-0000-4000-8000-0000000001b2'), '192.0.2.11', 'recent last_ip kept');
SELECT is((SELECT count(*)::int FROM public.obs_plugin_instances WHERE user_id = '54100000-0000-4000-8000-000000000101'), 2, 'plugin instance rows stay');
SELECT is((public.purge_live_retention() ->> 'live_sessions')::int, 0, 'a second run deletes nothing of ours');

SELECT is((SELECT count(*)::int FROM public.ingest_sessions
           WHERE user_id = '54100000-0000-4000-8000-000000000101' AND live_session_id IS NULL), 1,
          'the ingest session of a deleted live session stays');

SELECT * FROM finish();
ROLLBACK;
