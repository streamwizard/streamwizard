-- The foreign key to the channel of stream_viewer_counts gets the name its table and column give it
-- (stream_viewer_counts_broadcaster_id_fkey). The name only: nothing looks it up by name.
-- Skipped when it was already done.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.stream_viewer_counts'::regclass AND conname = 'fk_broadcaster'
  ) THEN
    ALTER TABLE public.stream_viewer_counts RENAME CONSTRAINT fk_broadcaster TO stream_viewer_counts_broadcaster_id_fkey;
  END IF;
END;
$$;

RESET lock_timeout;
