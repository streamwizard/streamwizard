-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on cms_comments(section_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY cms_comments_section_id_idx ON public.cms_comments (section_id);
