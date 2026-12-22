-- Viewer event retention, part 1 (GDPR F1). stream_events rows keep the free
-- text viewers typed: resub, cheer and chat notification messages, channel
-- point redemption input, and ban reasons. The VOD timeline and the overlays
-- only need it around a stream, so it is removed from the row after 30 days;
-- who, what and when stay until the row itself expires (90 days,
-- 20261216210100_stream_events_retention.sql).

CREATE OR REPLACE FUNCTION public.purge_stream_event_text()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.stream_events
  SET event_data = (event_data - ARRAY['message', 'user_input', 'reason']) || '{"text_purged": true}'::jsonb
  WHERE event_type IN (
      'channel.subscription.message',
      'channel.cheer',
      'channel.chat.notification',
      'channel.channel_points_custom_reward_redemption.add',
      'channel.ban'
    )
    AND created_at < now() - interval '30 days'
    AND NOT (event_data ? 'text_purged');

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.purge_stream_event_text() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_stream_event_text() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_stream_event_text() TO service_role;

-- Only rows that still carry text: the purged set would otherwise be re-read every night.
CREATE INDEX IF NOT EXISTS "stream_events_text_purge_idx"
    ON "public"."stream_events" ("created_at")
    WHERE "event_type" IN (
        'channel.subscription.message',
        'channel.cheer',
        'channel.chat.notification',
        'channel.channel_points_custom_reward_redemption.add',
        'channel.ban'
      )
      AND NOT ("event_data" ? 'text_purged');

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-stream-event-text',
    '23 4 * * *',
    $$ SELECT public.purge_stream_event_text(); $$
);
