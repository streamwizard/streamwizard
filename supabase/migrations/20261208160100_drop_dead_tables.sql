-- SW-537, step 2: drop the tables the apps no longer use (system_events,
-- custom_commands, irl_geo_track, testimonials), and take them out of
-- delete_user_data and purge_retention. Kept apart from 20261208160000 so a
-- production rollout can ship it after that code is live.

-- Same as 20261025120000_keep_shared_clips_on_user_delete.sql without the
-- deletes from the dropped tables.
CREATE OR REPLACE FUNCTION public.delete_user_data(
  p_twitch_user_id text,
  p_reason text DEFAULT 'requested',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_user_id uuid;
  v_discord_user_id text;
BEGIN
  SELECT user_id INTO v_user_id
  FROM public.integrations_twitch
  WHERE twitch_user_id = p_twitch_user_id;

  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Read the Discord id before the integration rows go.
  SELECT discord_user_id INTO v_discord_user_id
  FROM public.integrations_discord
  WHERE user_id = v_user_id;

  PERFORM public.emit_platform_event(
    'user.deleted', v_user_id, p_actor_user_id,
    public.platform_event_identity(v_user_id) || jsonb_build_object(
      'reason', CASE WHEN p_reason IN ('requested', 'twitch_revoked', 'admin') THEN p_reason ELSE 'requested' END
    ) || CASE
      WHEN p_actor_user_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object(
        'actor_twitch_username', (SELECT twitch_username FROM public.integrations_twitch WHERE user_id = p_actor_user_id),
        'actor_avatar_url', (SELECT profile_image_url FROM public.integrations_twitch WHERE user_id = p_actor_user_id)
      )
    END
  );

  -- Server log (message.* events): drop the text of their messages now
  -- instead of waiting for the 30-day purge. Bulk-delete lines ('lines')
  -- aren't tied to one author and go with the purge.
  IF v_discord_user_id IS NOT NULL THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
    WHERE event_type LIKE 'message.%'
      AND payload->>'discord_user_id' = v_discord_user_id
      AND NOT (payload ? 'text_purged');
  END IF;

  -- Feedback and ticket events: the text they wrote goes too.
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['description', 'subject', 'contact', 'comment'])
  WHERE subject_user_id = v_user_id
    AND payload ?| ARRAY['description', 'subject', 'contact', 'comment'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymise rather than delete, so staff
  -- replies and the timeline still make sense.
  IF v_discord_user_id IS NOT NULL THEN
    UPDATE public.discord_ticket_messages
    SET author_discord_id = NULL, author_name = 'Deleted user', author_avatar_url = NULL,
        content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
    WHERE author_discord_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET actor_discord_id = NULL, actor_name = 'Deleted user'
    WHERE actor_discord_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET opener_discord_user_id = 'deleted', opener_name = 'Deleted user',
        subject = 'Removed', description = '', close_reason = NULL, feedback_comment = NULL,
        references_message_url = NULL
    WHERE opener_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET claimed_by_discord_user_id = NULL, claimed_by_name = 'Deleted user'
    WHERE claimed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET closed_by_discord_user_id = NULL, closed_by_name = 'Deleted user', close_reason = NULL
    WHERE closed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET close_requested_by = NULL
    WHERE close_requested_by = v_discord_user_id;

    UPDATE public.discord_tickets
    SET created_by_discord_user_id = NULL
    WHERE created_by_discord_user_id = v_discord_user_id;

    DELETE FROM public.discord_ticket_members WHERE discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_members SET added_by_discord_user_id = NULL
    WHERE added_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET target_discord_id = NULL, target_name = 'Deleted user'
    WHERE target_discord_id = v_discord_user_id;
  END IF;

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.pending_clips WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  DELETE FROM public.stream_events WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
  DELETE FROM public.commands WHERE channel_id = p_twitch_user_id;
  -- SW-107: clips other users filed in their folders stay, detached from this
  -- account. Their VOD goes below, so the link to it goes too.
  UPDATE public.clips c
  SET user_id = NULL, video_id = NULL, vod_offset = NULL
  WHERE c.user_id = v_user_id
    AND EXISTS (
      SELECT 1 FROM public.clip_folder_junction cfj
      WHERE cfj.clip_id = c.twitch_clip_id AND cfj.user_id <> v_user_id
    );
  -- clips must be deleted before vods: clips_video_id_fkey references vods.video_id.
  DELETE FROM public.clips WHERE user_id = v_user_id;
  DELETE FROM public.vods WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.clip_folders WHERE user_id = v_user_id;
  DELETE FROM public.feedback WHERE user_id = v_user_id;
  DELETE FROM public.user_state_definitions WHERE user_id = v_user_id;
  DELETE FROM public.user_states WHERE user_id = v_user_id;
  -- user_roles rows go with the account; that isn't a revoke, so no event.
  PERFORM set_config('streamwizard.suppress_role_event', 'on', true);
  DELETE FROM public.user_roles WHERE user_id = v_user_id;
  DELETE FROM public.user_preferences WHERE user_id = v_user_id;
  DELETE FROM public.integrations_twitch WHERE user_id = v_user_id;
  DELETE FROM public.integrations WHERE user_id = v_user_id;
  DELETE FROM public.users WHERE id = v_user_id;

  RETURN v_user_id;
END;
$$;

-- Same as 20261208140000_data_retention.sql without system_events. Grants and
-- the cron job are kept by CREATE OR REPLACE.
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

-- Rows that pointed at a custom command would be left as enabled commands
-- with nothing to run; the FK cascade removes them first.
DELETE FROM public.custom_commands;
ALTER TABLE public.commands DROP COLUMN IF EXISTS custom_command_id;
DROP TABLE IF EXISTS public.custom_commands;
DROP TABLE IF EXISTS public.system_events;
DROP TABLE IF EXISTS public.irl_geo_track;
DROP TABLE IF EXISTS public.testimonials;

-- The retention job for irl_geo_track (20260802030000) would fail every night.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-irl-geo-track') THEN
    PERFORM cron.unschedule('purge-irl-geo-track');
  END IF;
END;
$$;
