-- Stream events are written by the server only, belong to a stream of their
-- own channel, and go when that stream goes. Live status is read per channel.
--
-- 1. Only the service role writes stream_events (the event logger in
--    @repo/logger). Signed-in users keep reading their own channel's events.
-- 2. An event's stream is a stream of the same channel: the foreign key now
--    covers (stream_id, broadcaster_id). stream_id is NOT NULL, so the old
--    ON DELETE SET NULL could never apply; deleting a stream deletes its events.
-- 3. A signed-in user reads the live status of their own channel. Every other
--    reader (bots, pollers, overlays, web-admin) uses the service role.

-- 1. Server-only writes ---------------------------------------------------------
DROP POLICY IF EXISTS stream_events_insert ON public.stream_events;
DROP POLICY IF EXISTS stream_events_update ON public.stream_events;
DROP POLICY IF EXISTS stream_events_delete ON public.stream_events;
REVOKE INSERT, UPDATE, DELETE ON public.stream_events FROM authenticated;

-- 2. An event belongs to a stream of its own channel ---------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.vods'::regclass AND conname = 'vods_stream_id_broadcaster_id_key') THEN
    ALTER TABLE public.vods
      ADD CONSTRAINT vods_stream_id_broadcaster_id_key UNIQUE USING INDEX vods_stream_id_broadcaster_id_key;
  END IF;
END $$;

-- NOT VALID: new and changed rows are checked from now on; rows already there
-- are not scanned, so the deploy takes no long lock on a large table.
ALTER TABLE public.stream_events
  DROP CONSTRAINT IF EXISTS stream_events_stream_id_fkey,
  DROP CONSTRAINT IF EXISTS stream_events_stream_id_broadcaster_id_fkey,
  ADD CONSTRAINT stream_events_stream_id_broadcaster_id_fkey
    FOREIGN KEY (stream_id, broadcaster_id) REFERENCES public.vods (stream_id, broadcaster_id)
    ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;

-- 3. Live status per channel -----------------------------------------------------
DROP POLICY IF EXISTS "Authenticated users can view live status" ON public.broadcaster_live_status;
DROP POLICY IF EXISTS "Users can view their own live status" ON public.broadcaster_live_status;
CREATE POLICY "Users can view their own live status" ON public.broadcaster_live_status
  FOR SELECT TO authenticated
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));
