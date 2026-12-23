-- Index for the foreign key cms_comments.resolved_by -> auth.users (who resolved an editorial note).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_comments_resolved_by_idx
  ON public.cms_comments (resolved_by) WHERE resolved_by IS NOT NULL;
