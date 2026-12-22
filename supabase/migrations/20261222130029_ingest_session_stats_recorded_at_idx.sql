-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Finds rows by age. Btree, not BRIN: once old rows are deleted, new rows reuse
-- their pages, so BRIN ranges would match every run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ingest_session_stats_recorded_at_idx
    ON public.ingest_session_stats USING btree (recorded_at);
