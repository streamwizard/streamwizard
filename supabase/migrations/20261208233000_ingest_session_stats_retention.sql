-- ingest_session_stats retention (SW-545).
--
-- rest-api now stores one row per session per 10 s (it folds the nodes' 1 s
-- samples at insert); this purges rows older than 30 days, at most p_batch
-- rows per run so one run stays a short transaction. pg_cron runs it every
-- 15 minutes: 20,000 rows per run keeps up with about 200 sessions streaming
-- at once, and a backlog of old 1 s rows drains at about 2 million a day.
--
-- recorded_at is indexed in 20261208232900. Both older indexes stay:
-- session_id serves the ingest_sessions cascade and
-- close_stale_ingest_sessions(), user_id the auth.users cascade.

CREATE OR REPLACE FUNCTION public.purge_ingest_session_stats(p_batch integer DEFAULT 20000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.ingest_session_stats WHERE id IN (
    SELECT id FROM public.ingest_session_stats
    WHERE recorded_at < now() - interval '30 days'
    LIMIT COALESCE(p_batch, 20000));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.purge_ingest_session_stats(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_ingest_session_stats(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_ingest_session_stats(integer) TO service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-ingest-session-stats',
    '7-59/15 * * * *',
    $$ SELECT public.purge_ingest_session_stats(); $$
);
