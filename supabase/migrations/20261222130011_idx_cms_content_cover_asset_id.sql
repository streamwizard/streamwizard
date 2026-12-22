-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on cms_content(cover_asset_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY cms_content_cover_asset_id_idx ON public.cms_content (cover_asset_id);
