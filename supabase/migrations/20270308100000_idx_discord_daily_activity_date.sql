-- SW-935. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- For purge_discord_analytics(), which looks for old rows of every server.
CREATE INDEX CONCURRENTLY discord_daily_activity_date_idx ON public.discord_daily_activity (activity_date);
