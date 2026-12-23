-- Index for the foreign key discord_settings_audit.changed_by -> auth.users (who changed a Discord setting).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS discord_settings_audit_changed_by_idx
  ON public.discord_settings_audit (changed_by) WHERE changed_by IS NOT NULL;
