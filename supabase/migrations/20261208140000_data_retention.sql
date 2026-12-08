-- Data retention (SW-541). Logs, history and IP addresses were kept forever.
--
-- purge_retention() deletes (or, for IP addresses, nulls) rows past their
-- retention period, at most p_batch rows per table per run so one run stays
-- a short transaction; pg_cron runs it every 15 minutes, so a backlog drains
-- over a few days. Every WHERE below is backed by an index.
--
-- Periods:
--   system_events                         30 days
--   platform_events delivered/skipped     30 days, failed 90 days (pending: never)
--   stream_events, stream_viewer_counts   90 days
--   alert_events                          90 days
--   discord_voice_sessions                90 days after leaving
--   discord_settings_audit                1 year
--   discord_daily_activity                2 years (the yearly /recap reads last year)
--   twitch_asset_cache                    1 day after it expired
--   ingest_sessions.remote_ip             nulled 30 days after the session ended
--
-- live_sessions and obs_plugin_instances live in the StreamWizard Live
-- migrations and get their own job there.
--
-- ingest_sessions rows themselves stay: ingest_session_stats cascades from
-- them and has its own retention.
--
-- close_stale_ingest_sessions() ends open ingest sessions nobody will end:
-- the node crashed or restarted (it ends a session only when the sender
-- disconnects) or the node was deleted (node_id is NULL, and the node-scoped
-- end call can never match the row again). Live sessions send stats every
-- few seconds, so an hour without stats means the session is gone. The
-- hour (not less) rides out a rest-api or database outage while a stream runs.

-- Indexes the purges use (the others already exist).
CREATE INDEX IF NOT EXISTS "discord_voice_sessions_left_at_idx"
    ON "public"."discord_voice_sessions" ("left_at");
CREATE INDEX IF NOT EXISTS "discord_settings_audit_created_at_idx"
    ON "public"."discord_settings_audit" ("created_at");
CREATE INDEX IF NOT EXISTS "discord_daily_activity_activity_date_idx"
    ON "public"."discord_daily_activity" ("activity_date");
CREATE INDEX IF NOT EXISTS "ingest_sessions_ended_at_with_ip_idx"
    ON "public"."ingest_sessions" ("ended_at") WHERE "remote_ip" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "ingest_sessions_open_started_at_idx"
    ON "public"."ingest_sessions" ("started_at") WHERE "ended_at" IS NULL;

CREATE OR REPLACE FUNCTION public.purge_retention(p_batch integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb := '{}'::jsonb;
  v_count integer;
BEGIN
  DELETE FROM public.system_events WHERE id IN (
    SELECT id FROM public.system_events
    WHERE created_at < now() - interval '30 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('system_events', v_count);

  DELETE FROM public.platform_events WHERE id IN (
    SELECT id FROM public.platform_events
    WHERE created_at < now() - interval '30 days'
      AND (status IN ('delivered', 'skipped')
           OR (status = 'failed' AND created_at < now() - interval '90 days'))
    LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('platform_events', v_count);

  DELETE FROM public.stream_events WHERE id IN (
    SELECT id FROM public.stream_events
    WHERE created_at < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('stream_events', v_count);

  DELETE FROM public.stream_viewer_counts WHERE id IN (
    SELECT id FROM public.stream_viewer_counts
    WHERE recorded_at < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('stream_viewer_counts', v_count);

  DELETE FROM public.alert_events WHERE id IN (
    SELECT id FROM public.alert_events
    WHERE created_at < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('alert_events', v_count);

  DELETE FROM public.discord_voice_sessions WHERE id IN (
    SELECT id FROM public.discord_voice_sessions
    WHERE left_at < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_voice_sessions', v_count);

  DELETE FROM public.discord_settings_audit WHERE id IN (
    SELECT id FROM public.discord_settings_audit
    WHERE created_at < now() - interval '1 year' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_settings_audit', v_count);

  DELETE FROM public.discord_daily_activity WHERE id IN (
    SELECT id FROM public.discord_daily_activity
    WHERE activity_date < current_date - interval '2 years' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_daily_activity', v_count);

  DELETE FROM public.twitch_asset_cache WHERE cache_key IN (
    SELECT cache_key FROM public.twitch_asset_cache
    WHERE expires_at < now() - interval '1 day' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('twitch_asset_cache', v_count);

  UPDATE public.ingest_sessions SET remote_ip = NULL WHERE id IN (
    SELECT id FROM public.ingest_sessions
    WHERE remote_ip IS NOT NULL AND ended_at < now() - interval '30 days' LIMIT p_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_sessions_remote_ip', v_count);

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.purge_retention(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_retention(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_retention(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.close_stale_ingest_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  -- ended_at = the last sign of life, not now(), so durations stay right.
  UPDATE public.ingest_sessions s
  SET ended_at = GREATEST(s.started_at, (
        SELECT max(st.recorded_at) FROM public.ingest_session_stats st
        WHERE st.session_id = s.id))
  WHERE s.ended_at IS NULL
    AND s.started_at < now() - interval '1 hour'
    AND (s.node_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.ingest_session_stats st
          WHERE st.session_id = s.id
            AND st.recorded_at >= now() - interval '1 hour'));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.close_stale_ingest_sessions() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.close_stale_ingest_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_stale_ingest_sessions() TO service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-retention',
    '*/15 * * * *',
    $$ SELECT public.purge_retention(); $$
);

SELECT cron.schedule(
    'close-stale-ingest-sessions',
    '*/5 * * * *',
    $$ SELECT public.close_stale_ingest_sessions(); $$
);
