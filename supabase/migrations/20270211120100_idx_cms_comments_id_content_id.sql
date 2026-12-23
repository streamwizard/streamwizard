-- CONCURRENTLY can't run in a transaction or a multi-statement migration (the
-- CLI pipelines a file), so each index change is its own file.
-- For the foreign key in the next migration: a reply names its parent together
-- with the post both are on.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS cms_comments_id_content_id_key ON public.cms_comments (id, content_id);
