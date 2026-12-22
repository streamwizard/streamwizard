-- Data retention (20261222143000_data_retention.sql) finds old rows through this index.
-- A session without an end time counts from its start.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ingest_sessions_last_active_idx
    ON public.ingest_sessions ((COALESCE(ended_at, started_at)));
