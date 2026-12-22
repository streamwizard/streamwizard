-- Data retention (20261222143000_data_retention.sql) finds old rows through this index.
-- Only rows that still hold typed text.
CREATE INDEX CONCURRENTLY IF NOT EXISTS setup_blocker_responses_details_idx
    ON public.setup_blocker_responses (answered_at) WHERE details IS NOT NULL;
