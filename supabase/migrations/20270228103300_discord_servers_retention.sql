-- How long the data of streamers' Discord servers stays.
--
-- What people set up stays until they change it or the server goes. What the
-- bot did is cleaned up here: posts and workflow messages after 90 days,
-- schedule events 30 days after they started, roles that were taken back after
-- 7 days, and our own role marks after a day. An invite link that is gone and
-- never brought anybody in goes a day later: the last person to use it can
-- still be on their way in.

-- The body of 20270225120000_admin_actions.sql, plus the discord_* tables
-- under their own period.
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

  -- 1 day ------------------------------------------------------------------
  DELETE FROM public.discord_role_marks m USING (
    SELECT guild_id, discord_user_id, role_id FROM public.discord_role_marks
    WHERE changed_at < now() - interval '1 day'
    ORDER BY changed_at LIMIT p_batch) old
  WHERE m.guild_id = old.guild_id AND m.discord_user_id = old.discord_user_id AND m.role_id = old.role_id
    AND m.changed_at < now() - interval '1 day';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_role_marks', v_count);

  -- Roles nobody can get any more -------------------------------------------
  DELETE FROM public.discord_role_grants WHERE id = ANY (ARRAY(
    SELECT id FROM public.discord_role_grants
    WHERE state = 'waiting' AND give_before < now()
    ORDER BY give_before LIMIT p_batch))
    AND state = 'waiting';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_role_grants_waiting', v_count);

  -- 7 days ----------------------------------------------------------------
  DELETE FROM public.discord_role_grants WHERE id = ANY (ARRAY(
    SELECT id FROM public.discord_role_grants
    WHERE state = 'done' AND changed_at < now() - interval '7 days'
    ORDER BY changed_at LIMIT p_batch))
    AND state = 'done';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_role_grants_done', v_count);

  -- An invite link that stopped working a day ago and brought nobody in ------
  DELETE FROM public.discord_invite_links l USING (
    SELECT i.guild_id, i.code FROM public.discord_invite_links i
    WHERE i.gone_at < now() - interval '1 day'
      AND NOT EXISTS (SELECT 1 FROM public.discord_invite_joins j WHERE j.guild_id = i.guild_id AND j.code = i.code)
      AND NOT EXISTS (SELECT 1 FROM public.discord_invite_crowds c WHERE c.guild_id = i.guild_id AND c.code = i.code)
    ORDER BY i.gone_at LIMIT p_batch) old
  WHERE l.guild_id = old.guild_id AND l.code = old.code AND l.gone_at < now() - interval '1 day';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_invite_links', v_count);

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

  DELETE FROM public.discord_schedule_events e USING (
    SELECT guild_id, twitch_segment_id FROM public.discord_schedule_events
    WHERE starts_at < now() - interval '30 days'
    ORDER BY starts_at LIMIT p_batch) old
  WHERE e.guild_id = old.guild_id AND e.twitch_segment_id = old.twitch_segment_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_schedule_events', v_count);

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

  DELETE FROM public.discord_alert_posts WHERE id = ANY (ARRAY(
    SELECT id FROM public.discord_alert_posts
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_alert_posts', v_count);

  DELETE FROM public.discord_clip_posts p USING (
    SELECT rule_id, twitch_clip_id FROM public.discord_clip_posts
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch) old
  WHERE p.rule_id = old.rule_id AND p.twitch_clip_id = old.twitch_clip_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_clip_posts', v_count);

  DELETE FROM public.discord_recap_posts p USING (
    SELECT guild_id, stream_id FROM public.discord_recap_posts
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch) old
  WHERE p.guild_id = old.guild_id AND p.stream_id = old.stream_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_recap_posts', v_count);

  DELETE FROM public.discord_workflow_messages m USING (
    SELECT channel_id, message_id FROM public.discord_workflow_messages
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch) old
  WHERE m.channel_id = old.channel_id AND m.message_id = old.message_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_workflow_messages', v_count);

  -- 180 days --------------------------------------------------------------
  DELETE FROM public.stream_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.stream_events
    WHERE created_at < now() - interval '180 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('stream_events', v_count);

  -- 1 year ----------------------------------------------------------------
  DELETE FROM public.admin_actions WHERE id = ANY (ARRAY(
    SELECT id FROM public.admin_actions
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('admin_actions', v_count);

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
