-- An element that is deleted and brought back with undo keeps its id, but its
-- live state goes with the delete. Its revision then started at 1 again, below
-- what an open overlay still holds, so the overlay took every new change for a
-- late message. The clock gives each new row a higher start than the one before
-- it: a change only adds 1. It fits in a safe integer in JavaScript.
SET lock_timeout = '10s';
ALTER TABLE public.overlay_item_live_states
  ALTER COLUMN revision SET DEFAULT (extract(epoch FROM clock_timestamp()) * 1000)::bigint;
RESET lock_timeout;
