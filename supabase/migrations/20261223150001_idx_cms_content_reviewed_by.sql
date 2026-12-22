-- Covers the foreign key on cms_content(reviewed_by): deleting an account.
CREATE INDEX CONCURRENTLY cms_content_reviewed_by_idx ON public.cms_content (reviewed_by);
