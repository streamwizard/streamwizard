-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Duplicate of, or a leading-column prefix of, another index on the same table.
DROP INDEX CONCURRENTLY IF EXISTS public.discord_command_permissions_guild_command_idx;
