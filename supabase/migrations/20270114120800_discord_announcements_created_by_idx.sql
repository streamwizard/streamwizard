-- Index for the foreign key discord_announcements.created_by -> auth.users (who wrote an announcement).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS discord_announcements_created_by_idx
  ON public.discord_announcements (created_by) WHERE created_by IS NOT NULL;
