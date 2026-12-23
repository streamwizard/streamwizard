-- Index for the foreign key cms_content.updated_by -> auth.users (who last changed a post).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_content_updated_by_idx
  ON public.cms_content (updated_by) WHERE updated_by IS NOT NULL;
