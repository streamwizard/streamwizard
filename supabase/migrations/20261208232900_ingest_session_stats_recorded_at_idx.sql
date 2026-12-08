-- SW-545. Backs the 30-day purge of ingest_session_stats
-- (20261208233000_ingest_session_stats_retention). CONCURRENTLY can't run in
-- a transaction or a multi-statement migration (the CLI pipelines a file),
-- so the index is its own file. Btree, not BRIN: the purge frees the oldest
-- pages and new rows reuse them, so BRIN ranges would match every run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ingest_session_stats_recorded_at_idx
    ON public.ingest_session_stats USING btree (recorded_at);
