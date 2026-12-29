-- The steps a ready-made workflow came with get a maximum size, like every other
-- column of a table that a signed-in user can write to.
SET lock_timeout = '10s';

ALTER TABLE public.workflows
  ADD CONSTRAINT workflows_ready_made_steps_size_check CHECK (pg_column_size(ready_made_steps) <= 8192);
