-- The unique constraint of broadcaster_live_status gets the name its table and column give it
-- (broadcaster_live_status_broadcaster_id_key). The name only: nothing looks it up by name.
-- Skipped when it was already done.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.broadcaster_live_status'::regclass AND conname = 'unique_broadcaster_live_status'
  ) THEN
    ALTER TABLE public.broadcaster_live_status RENAME CONSTRAINT unique_broadcaster_live_status TO broadcaster_live_status_broadcaster_id_key;
  END IF;
END;
$$;

RESET lock_timeout;
