-- For the content calendar: which versions went on the site in a period (SW-717).
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_revisions_put_live_idx
  ON public.cms_revisions (created_at) WHERE kind = 'publish';
