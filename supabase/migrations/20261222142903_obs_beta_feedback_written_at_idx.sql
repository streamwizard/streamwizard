-- Data retention (20261222143000_data_retention.sql) finds old rows through this index.
-- A draft that was never sent counts from its last change.
CREATE INDEX CONCURRENTLY IF NOT EXISTS obs_beta_feedback_written_at_idx
    ON public.obs_beta_feedback ((COALESCE(submitted_at, updated_at)));
