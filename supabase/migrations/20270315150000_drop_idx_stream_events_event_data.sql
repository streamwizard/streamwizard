-- SW-872. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- No query looks a row up by what is in event_data, and every insert had to update it.
DROP INDEX CONCURRENTLY IF EXISTS public.idx_stream_events_event_data;
