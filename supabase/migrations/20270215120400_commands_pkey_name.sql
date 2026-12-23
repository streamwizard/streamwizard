-- The primary key of commands gets the name its table and column give it
-- (commands_pkey). The name only: nothing looks it up by name.
-- Skipped when it was already done.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.commands'::regclass AND conname = 'command_settings_pkey'
  ) THEN
    ALTER TABLE public.commands RENAME CONSTRAINT command_settings_pkey TO commands_pkey;
  END IF;
END;
$$;

RESET lock_timeout;
