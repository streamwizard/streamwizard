-- SW-872. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- No query filters on provider.
DROP INDEX CONCURRENTLY IF EXISTS public.idx_stream_events_provider;
