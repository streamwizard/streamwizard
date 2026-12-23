-- Twitch says a stream went live before it lists that stream, so rest-api waits
-- up to two minutes for it. The event is kept here meanwhile: a restart in that
-- wait picks it up again, and only the process that takes it handles it.
ALTER TABLE public.broadcaster_live_status
  ADD COLUMN IF NOT EXISTS pending_online_event jsonb,
  ADD COLUMN IF NOT EXISTS pending_online_at timestamptz;

COMMENT ON COLUMN public.broadcaster_live_status.pending_online_event IS 'The stream.online event rest-api is still working on, null when there is none';
COMMENT ON COLUMN public.broadcaster_live_status.pending_online_at IS 'When that event arrived';
