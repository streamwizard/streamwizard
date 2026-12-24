-- close_stale_ingest_sessions (20270223100200) ends open ingest sessions that
-- are over: no stats for an hour, and a node that was deleted or stored stats
-- of other sessions meanwhile; or no stats for a day. Every session that may
-- still be streaming is left alone. Only the cron job may run it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

-- Access, schedule and index -------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.close_stale_ingest_sessions(integer)', 'EXECUTE'), 'anon cannot close sessions');
SELECT ok(NOT has_function_privilege('authenticated', 'public.close_stale_ingest_sessions(integer)', 'EXECUTE'), 'authenticated cannot close sessions');
SELECT ok(NOT has_function_privilege('service_role', 'public.close_stale_ingest_sessions(integer)', 'EXECUTE'), 'the service role cannot close sessions, only the job can');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'close-stale-ingest-sessions'$$, 'the job is scheduled');
SELECT has_index('public', 'ingest_sessions', 'ingest_sessions_open_started_at_idx', 'open sessions are found through an index');

-- Fixtures -----------------------------------------------------------------------
-- The counts below must only see this test's sessions (rolled back at the end).
DELETE FROM public.ingest_sessions;

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54100000-0000-4000-8000-0000000000a1', 'stale-sessions@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('54100000-0000-4000-8000-0000000000e1', '54100000-0000-4000-8000-0000000000a1', 'swtest-stale');
INSERT INTO public.ingest_nodes (id, name) VALUES
  ('54100000-0000-4000-8000-0000000000f1', 'swtest-stale-node'),
  ('54100000-0000-4000-8000-0000000000f2', 'swtest-stale-silent'),   -- nothing of it is stored for hours
  ('54100000-0000-4000-8000-0000000000f3', 'swtest-stale-back');     -- its stats just came back

INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, node_id, started_at, ended_at)
SELECT ('54100000-0000-4000-8000-00000000010' || n)::uuid, '54100000-0000-4000-8000-0000000000a1',
  '54100000-0000-4000-8000-0000000000e1', 'srt',
  CASE WHEN has_node THEN '54100000-0000-4000-8000-0000000000f1'::uuid END, now() - s, now() - e
FROM (VALUES
  (1, true,  interval '3 hours', NULL),               -- stats stopped 70 minutes ago
  (2, false, interval '4 hours', NULL),               -- node deleted, never sent stats
  (3, true,  interval '40 days', NULL),               -- its stats were already purged
  (4, true,  interval '3 hours', NULL),               -- streaming
  (5, false, interval '3 hours', NULL),               -- streaming, no node on the row
  (6, true,  interval '3 hours', NULL),               -- last stats exactly 1 hour ago
  (7, true,  interval '1 hour', NULL),                -- started exactly 1 hour ago, no stats yet
  (8, true,  interval '5 minutes', NULL),             -- just started, no stats yet
  (9, true,  interval '3 hours', interval '2 hours')  -- already ended
) v(n, has_node, s, e);

INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, recorded_at)
SELECT ('54100000-0000-4000-8000-00000000010' || n)::uuid, '54100000-0000-4000-8000-0000000000a1', 'srt', now() - a
FROM (VALUES
  (1, interval '100 minutes'), (1, interval '70 minutes'),
  (4, interval '2 hours'), (4, interval '30 minutes'), (4, interval '40 seconds'),
  (5, interval '40 seconds'),
  (6, interval '1 hour'),
  (9, interval '119 minutes')
) v(n, a);

CREATE FUNCTION pg_temp.ended(n integer) RETURNS timestamptz LANGUAGE sql AS
  $$SELECT ended_at FROM public.ingest_sessions WHERE id = ('54100000-0000-4000-8000-00000000010' || n)::uuid$$;

-- The nodes nothing was stored of for a while.
INSERT INTO public.ingest_sessions (id, user_id, key_id, protocol, node_id, started_at)
SELECT ('54100000-0000-4000-8000-00000000020' || n)::uuid, '54100000-0000-4000-8000-0000000000a1',
  '54100000-0000-4000-8000-0000000000e1', 'srt', ('54100000-0000-4000-8000-0000000000' || node)::uuid, now() - s
FROM (VALUES
  (1, 'f2', interval '5 hours'),   -- its stats stopped with the node's, 2 hours ago
  (2, 'f2', interval '2 hours'),   -- started since, no stats at all
  (3, 'f2', interval '3 days'),    -- its stats stopped 23 hours ago
  (4, 'f2', interval '3 days'),    -- its stats stopped 25 hours ago
  (5, 'f3', interval '5 hours'),   -- its stats are back
  (6, 'f3', interval '5 hours')    -- its stats aren't back yet
) v(n, node, s);

INSERT INTO public.ingest_session_stats (session_id, user_id, protocol, recorded_at)
SELECT ('54100000-0000-4000-8000-00000000020' || n)::uuid, '54100000-0000-4000-8000-0000000000a1', 'srt', now() - a
FROM (VALUES
  (1, interval '2 hours'), (3, interval '23 hours'), (4, interval '25 hours'),
  (5, interval '2 hours'), (5, interval '9 minutes'), (6, interval '2 hours')
) v(n, a);

CREATE FUNCTION pg_temp.quiet_ended(n integer) RETURNS timestamptz LANGUAGE sql AS
  $$SELECT ended_at FROM public.ingest_sessions WHERE id = ('54100000-0000-4000-8000-00000000020' || n)::uuid$$;

-- Runs --------------------------------------------------------------------------
SELECT is(public.close_stale_ingest_sessions(1), 1, 'a run ends at most p_batch sessions');
SELECT is(pg_temp.ended(3), now() - interval '40 days', 'it starts with the oldest; without stats left it ends at its start');
SELECT is(public.close_stale_ingest_sessions(), 3, 'the next run ends the rest');

SELECT is(pg_temp.ended(1), now() - interval '70 minutes', 'ends at its last stats row');
SELECT is(pg_temp.ended(2), now() - interval '4 hours', 'without stats it ends at its start');
SELECT is(pg_temp.ended(4), NULL, 'a session that sends stats stays open');
SELECT is(pg_temp.ended(5), NULL, 'so does one without a node on the row');
SELECT is(pg_temp.ended(6), NULL, 'last stats exactly 1 hour ago: still open');
SELECT is(pg_temp.ended(7), NULL, 'started exactly 1 hour ago: still open');
SELECT is(pg_temp.ended(8), NULL, 'just started, no stats yet: still open');
SELECT is(pg_temp.ended(9), now() - interval '2 hours', 'an ended session keeps its end time, also with stats after it');

SELECT is(pg_temp.quiet_ended(1), NULL, 'nothing of its node is stored any more: still open');
SELECT is(pg_temp.quiet_ended(2), NULL, 'also when it started since');
SELECT is(pg_temp.quiet_ended(3), NULL, 'and 23 hours later');
SELECT is(pg_temp.quiet_ended(4), now() - interval '25 hours', 'a day without stats ends it, at its last stats row');
SELECT is(pg_temp.quiet_ended(6), NULL, 'its node stores stats again since 9 minutes: still open');

SELECT is(public.close_stale_ingest_sessions(), 0, 'running it again changes nothing');

-- A minute later its node has stored 10 minutes of other stats, and none of it.
UPDATE public.ingest_session_stats SET recorded_at = recorded_at - interval '2 minutes'
WHERE session_id = '54100000-0000-4000-8000-000000000205' AND recorded_at > now() - interval '1 hour';
SELECT is(public.close_stale_ingest_sessions(), 1, 'the end of one session that never arrived');
SELECT is(pg_temp.quiet_ended(6), now() - interval '2 hours', 'ends at its last stats row');

SELECT * FROM finish();
ROLLBACK;
