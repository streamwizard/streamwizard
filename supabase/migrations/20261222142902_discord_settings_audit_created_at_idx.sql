-- Data retention (20261222143000_data_retention.sql) finds old rows through this index.
-- The existing index starts with guild_id.
CREATE INDEX CONCURRENTLY IF NOT EXISTS discord_settings_audit_created_at_idx
    ON public.discord_settings_audit (created_at);
