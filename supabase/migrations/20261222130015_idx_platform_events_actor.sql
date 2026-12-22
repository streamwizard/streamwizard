-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Admin user activity filters subject_user_id OR actor_user_id; subject has an index.
CREATE INDEX CONCURRENTLY platform_events_actor_user_id_idx
  ON public.platform_events (actor_user_id) WHERE actor_user_id IS NOT NULL;
