-- Data retention (20261222143000_data_retention.sql) finds old rows through this index.
-- The existing indexes are on occurred_at.
CREATE INDEX CONCURRENTLY IF NOT EXISTS backup_events_received_at_idx
    ON public.backup_events (received_at);
