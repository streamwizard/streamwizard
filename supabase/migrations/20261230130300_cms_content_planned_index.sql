-- The few posts with a planned update, and the foreign key.
CREATE INDEX CONCURRENTLY IF NOT EXISTS cms_content_planned_revision_id_idx
  ON public.cms_content (planned_revision_id) WHERE planned_revision_id IS NOT NULL;
