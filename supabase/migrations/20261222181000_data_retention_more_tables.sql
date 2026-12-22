-- Retention, part 2 (SW-541). Extends 20261222143000_data_retention.sql, whose
-- periods stay as they are.
--
-- purge_data_past_retention() takes two more tables:
--   180 days stream_events        created_at. Same period as before; it had its
--                                 own nightly job that deleted everything in
--                                 one statement. Now it goes in batches too.
--   1 day    twitch_asset_cache   after expires_at. Reads skip expired rows, so
--                                 nothing in use goes. It holds a row per
--                                 chatter seen, not just per channel.
--
-- purge-stream-event-text stays: it strips what viewers typed after 30 days.
--
-- Left out on purpose: stream_viewer_counts, discord_voice_sessions and
-- discord_daily_activity have no agreed period. A Discord member's activity
-- goes when they leave the server or ask for it (20261222141000).
--
-- docs/compliance-workflows.md (1.3) and the privacy policy (section 5) name
-- the periods; change them together.

CREATE OR REPLACE FUNCTION public.purge_data_past_retention(p_batch integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb := '{}'::jsonb;
  v_count integer;
BEGIN
  -- 1 day after it expired --------------------------------------------------
  -- Checked again on the delete: a row can be refreshed under the same key.
  DELETE FROM public.twitch_asset_cache WHERE cache_key = ANY (ARRAY(
    SELECT cache_key FROM public.twitch_asset_cache
    WHERE expires_at < now() - interval '1 day'
    ORDER BY expires_at LIMIT p_batch))
    AND expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('twitch_asset_cache', v_count);

  -- 30 days ---------------------------------------------------------------
  UPDATE public.ingest_sessions SET remote_ip = NULL WHERE id = ANY (ARRAY(
    SELECT id FROM public.ingest_sessions
    WHERE COALESCE(ended_at, started_at) < now() - interval '30 days'
      AND remote_ip IS NOT NULL
    ORDER BY COALESCE(ended_at, started_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_sessions_remote_ip', v_count);

  DELETE FROM public.ingest_session_stats WHERE id = ANY (ARRAY(
    SELECT id FROM public.ingest_session_stats
    WHERE recorded_at < now() - interval '30 days'
    ORDER BY recorded_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_session_stats', v_count);

  DELETE FROM public.system_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.system_events
    WHERE created_at < now() - interval '30 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('system_events', v_count);

  -- 30 days when delivered or skipped, 90 when failed ----------------------
  DELETE FROM public.platform_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.platform_events
    WHERE created_at < now() - interval '30 days'
      AND (status IN ('delivered', 'skipped')
           OR (status = 'failed' AND created_at < now() - interval '90 days'))
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('platform_events', v_count);

  -- 90 days ---------------------------------------------------------------
  -- Deleting a session cascades to its stats. Waiting until they are gone
  -- keeps the batch small, and keeps a session that is still sending.
  DELETE FROM public.ingest_sessions WHERE id = ANY (ARRAY(
    SELECT s.id FROM public.ingest_sessions s
    WHERE COALESCE(s.ended_at, s.started_at) < now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM public.ingest_session_stats st WHERE st.session_id = s.id)
    ORDER BY COALESCE(s.ended_at, s.started_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_sessions', v_count);

  DELETE FROM public.alert_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.alert_events
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('alert_events', v_count);

  DELETE FROM public.backup_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.backup_events
    WHERE received_at < now() - interval '90 days'
    ORDER BY received_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('backup_events', v_count);

  -- 180 days --------------------------------------------------------------
  DELETE FROM public.stream_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.stream_events
    WHERE created_at < now() - interval '180 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('stream_events', v_count);

  -- 1 year ----------------------------------------------------------------
  DELETE FROM public.discord_settings_audit WHERE id = ANY (ARRAY(
    SELECT id FROM public.discord_settings_audit
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_settings_audit', v_count);

  DELETE FROM public.feedback WHERE id = ANY (ARRAY(
    SELECT id FROM public.feedback
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('feedback', v_count);

  DELETE FROM public.obs_beta_feedback WHERE user_id = ANY (ARRAY(
    SELECT user_id FROM public.obs_beta_feedback
    WHERE COALESCE(submitted_at, updated_at) < now() - interval '1 year'
    ORDER BY COALESCE(submitted_at, updated_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('obs_beta_feedback', v_count);

  UPDATE public.setup_blocker_responses SET details = NULL WHERE user_id = ANY (ARRAY(
    SELECT user_id FROM public.setup_blocker_responses
    WHERE answered_at < now() - interval '1 year'
      AND details IS NOT NULL
    ORDER BY answered_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('setup_blocker_responses_details', v_count);

  RETURN v_result;
END;
$$;

-- Only the cron job (postgres) runs it. No app calls it.
ALTER FUNCTION public.purge_data_past_retention(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_data_past_retention(integer) FROM PUBLIC, anon, authenticated, service_role;

-- Replaces 20261216210100_stream_events_retention.sql and
-- 20261222152000_stream_events_180_days.sql.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-stream-events') THEN
    PERFORM cron.unschedule('purge-stream-events');
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.purge_old_stream_events();
