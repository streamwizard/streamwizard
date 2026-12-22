-- Data retention (GDPR review, F5; Art. 5(1)(e)): logs, ingest history and
-- feedback go after a fixed period. The privacy policy (section 5) and
-- docs/compliance-workflows.md (1.3) name the same periods; change them together.
--
--   30 days  ingest_sessions.remote_ip       cleared, from the end of the session
--            ingest_session_stats            recorded_at
--            system_events                   created_at
--            platform_events                 created_at, delivered or skipped
--   90 days  ingest_sessions                 from the end of the session
--            platform_events                 created_at, failed
--            alert_events                    created_at
--            backup_events                   received_at (was 180 days)
--   1 year   discord_settings_audit          created_at
--            feedback                        created_at
--            obs_beta_feedback               submitted_at, a draft its last change
--            setup_blocker_responses.details cleared, from the answer
--
-- An ingest session without an end time (the node crashed) counts from its
-- start. platform_events that are still pending are never deleted: they have
-- yet to be posted. The setup_blocker_responses row and its chosen answer
-- stay, because the row is what keeps the dashboard from asking again.
--
-- Each run takes at most p_batch rows per table, oldest first, so a run stays
-- a short transaction. It runs every 15 minutes, which works through a backlog
-- in the background. Every lookup below has an index; the ones that were
-- missing are in 20261222142901 to 20261222142905. The ids go in as an array
-- so the delete uses the primary key instead of reading the whole table.
--
-- Left out on purpose: stream_events (purge-stream-events, its own job),
-- Discord activity and member tables, and testimonials (published quotes,
-- removed by hand or with the account). purge-platform-event-message-text
-- stays: it also strips the text of failed and pending events after 30 days.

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

ALTER FUNCTION public.purge_data_past_retention(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_data_past_retention(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_data_past_retention(integer) TO service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-data-past-retention',
    '*/15 * * * *',
    $$ SELECT public.purge_data_past_retention(); $$
);

-- backup_events had its own job (180 days, 20260928140000_backup_monitoring.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-backup-events') THEN
    PERFORM cron.unschedule('purge-backup-events');
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.purge_backup_events();
