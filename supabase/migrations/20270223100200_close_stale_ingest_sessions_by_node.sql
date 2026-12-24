-- Ends ingest sessions nobody else will end (SW-829). A node ends a session when
-- the sender disconnects, and ends what an earlier run left open when it starts
-- again. What is left: an end that never arrived, and a node that is gone.
--
-- An hour without stats is not enough to end a session: when nothing of the
-- node is stored, its streams can still be running. The session also has to be
-- one of these:
--   * its node was deleted (node_id is null then: rest-api always fills it);
--   * its node did store stats of other sessions during that hour. Running
--     sessions share the node's batches, so this one is not running. The last
--     10 minutes don't count: after an outage the first batches may still be
--     on their way;
--   * it has no stats for 24 hours. The node is gone for good.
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
  WITH reporting AS MATERIALIZED (
    SELECT DISTINCT o.node_id
    FROM public.ingest_session_stats st
    JOIN public.ingest_sessions o ON o.id = st.session_id
    WHERE st.recorded_at >= now() - interval '1 hour'
      AND st.recorded_at < now() - interval '10 minutes'
      AND o.node_id IS NOT NULL
  )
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
        AND (
          o.node_id IS NULL
          OR o.node_id IN (SELECT r.node_id FROM reporting r)
          OR (o.started_at < now() - interval '24 hours'
            AND NOT EXISTS (
              SELECT 1 FROM public.ingest_session_stats st
              WHERE st.session_id = o.id
                AND st.recorded_at >= now() - interval '24 hours')))
      ORDER BY o.started_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.close_stale_ingest_sessions(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.close_stale_ingest_sessions(integer) FROM PUBLIC, anon, authenticated, service_role;
