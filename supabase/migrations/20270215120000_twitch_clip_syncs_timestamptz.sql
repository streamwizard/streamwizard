-- twitch_clip_syncs: created_at and updated_at become timestamptz, like every
-- other timestamp in the schema. As timestamp without time zone they held a
-- wall-clock time that meant another moment to a session in another zone.
--
-- Both were only ever written by their default (CURRENT_TIMESTAMP), on a
-- database whose time zone is UTC, so the stored values are read as UTC. The
-- defaults stay as they are.
--
-- One statement, so the table is rewritten once. It holds one row per account
-- that has synced clips.
SET lock_timeout = '10s';

ALTER TABLE public.twitch_clip_syncs
  ALTER COLUMN created_at TYPE timestamptz USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE timestamptz USING updated_at AT TIME ZONE 'UTC';

RESET lock_timeout;
