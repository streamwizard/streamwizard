-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on user_subscriptions(plan_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY user_subscriptions_plan_id_idx ON public.user_subscriptions (plan_id);
