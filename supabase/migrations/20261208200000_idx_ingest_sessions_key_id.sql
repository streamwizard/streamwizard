-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on ingest_sessions(key_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY ingest_sessions_key_id_idx ON public.ingest_sessions (key_id);
