-- Index for the foreign key user_subscriptions.granted_by -> auth.users (who granted a subscription).
-- Deleting an account clears this column in the rows that name it; with the
-- index that is a lookup instead of a read of the whole table. Partial,
-- because rows without a value are never looked up. Alone in its file
-- because CONCURRENTLY cannot run with other statements.
CREATE INDEX CONCURRENTLY IF NOT EXISTS user_subscriptions_granted_by_idx
  ON public.user_subscriptions (granted_by) WHERE granted_by IS NOT NULL;
