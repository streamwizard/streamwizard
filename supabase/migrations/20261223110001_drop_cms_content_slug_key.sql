-- SW-637. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Two drafts may share a slug: drafts are found by id, and
-- cms_content_published_slug_key still allows one live post per slug.
DROP INDEX CONCURRENTLY IF EXISTS public.cms_content_slug_key;
