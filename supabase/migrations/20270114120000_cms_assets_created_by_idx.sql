-- Index for the foreign key cms_assets.created_by -> auth.users (who uploaded an asset).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_assets_created_by_idx
  ON public.cms_assets (created_by) WHERE created_by IS NOT NULL;
