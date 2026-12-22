-- close_stale_ingest_sessions (20261222182000_close_stale_ingest_sessions.sql)
-- finds open sessions through this index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ingest_sessions_open_started_at_idx
    ON public.ingest_sessions (started_at) WHERE ended_at IS NULL;
