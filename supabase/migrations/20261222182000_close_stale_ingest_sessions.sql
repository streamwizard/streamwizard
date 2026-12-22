-- Ends ingest sessions nobody else will end (SW-541). A node ends a session
-- when the sender disconnects; when the node crashes, restarts or is deleted,
-- the row stayed open forever. A streaming session sends stats all the time, so
-- an hour without any means it is over. The hour, not less, rides out an outage
-- of rest-api or the database.
--
-- Stats are the only sign of life used here. A missing node_id says nothing: a
-- session can be streaming without one.
--
-- ended_at becomes the last stats row, not now(), so durations stay right. A
-- session without any stats ends at its start.

CREATE OR REPLACE FUNCTION public.close_stale_ingest_sessions(p_batch integer DEFAULT 1000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  -- ended_at is checked again on the update: the node may just have ended it.
  UPDATE public.ingest_sessions s
  SET ended_at = GREATEST(s.started_at, (
        SELECT max(st.recorded_at) FROM public.ingest_session_stats st
        WHERE st.session_id = s.id))
  WHERE s.ended_at IS NULL
    AND s.id = ANY (ARRAY(
      SELECT o.id FROM public.ingest_sessions o
      WHERE o.ended_at IS NULL
        AND o.started_at < now() - interval '1 hour'
        AND NOT EXISTS (
          SELECT 1 FROM public.ingest_session_stats st
          WHERE st.session_id = o.id
            AND st.recorded_at >= now() - interval '1 hour')
      ORDER BY o.started_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.close_stale_ingest_sessions(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.close_stale_ingest_sessions(integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'close-stale-ingest-sessions',
    '*/5 * * * *',
    $$ SELECT public.close_stale_ingest_sessions(); $$
);
