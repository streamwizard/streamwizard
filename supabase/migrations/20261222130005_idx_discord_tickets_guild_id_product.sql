-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on discord_tickets(guild_id, product): parent deletes and joins.
CREATE INDEX CONCURRENTLY discord_tickets_guild_id_product_idx ON public.discord_tickets (guild_id, product);
