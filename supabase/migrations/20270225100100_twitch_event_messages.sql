-- The ids of the Twitch EventSub messages the bot took on in the last day.
-- Twitch can deliver a message more than once, and during a deploy two bots
-- can get the same one. The bot adds the id first and handles the message only
-- when it was not here yet, so an alert plays once and stream_events gets one
-- row.
--
-- A table of its own and not a unique column on stream_events: that one only
-- gets a row while the channel is live, and an alert also plays offline. This
-- one stays small, so the check costs one key lookup.

CREATE TABLE public.twitch_event_messages (
  message_id  text PRIMARY KEY CHECK (char_length(message_id) <= 200),
  received_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.twitch_event_messages IS
  'EventSub message ids the bot handled, kept for a day to refuse a second delivery. Service role only';

-- Service role only (the bot): no policies, no grants to anon or authenticated.
ALTER TABLE public.twitch_event_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.twitch_event_messages FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.purge_twitch_event_messages()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.twitch_event_messages WHERE received_at < now() - interval '1 day';
$$;

ALTER FUNCTION public.purge_twitch_event_messages() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_twitch_event_messages() FROM PUBLIC, anon, authenticated, service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-twitch-event-messages',
    '41 * * * *',
    $$ SELECT public.purge_twitch_event_messages(); $$
);
