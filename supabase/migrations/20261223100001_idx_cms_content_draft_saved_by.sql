-- SW-641. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on cms_content(draft_saved_by): deleting an account.
CREATE INDEX CONCURRENTLY cms_content_draft_saved_by_idx ON public.cms_content (draft_saved_by);
