-- Index for the foreign key cms_comments.created_by -> auth.users (who wrote an editorial note).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_comments_created_by_idx
  ON public.cms_comments (created_by) WHERE created_by IS NOT NULL;
