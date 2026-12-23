-- Account deletion also clears the media library, the ticket card and the form
-- answers (SW-821).
--
-- 1. The storage counter of a media library follows its files. When a file row
--    is deleted the counter only goes down: it no longer makes a new counter
--    row, which has nothing to belong to while the account itself is going.
-- 2. delete_user_data_by_user_id removes the file rows and the counter, so
--    nothing of the media library is left when the sign-in account goes.
-- 3. It also empties what the bot posted in the tickets they opened (the card
--    repeats their form and holds the files they added to it) and deletes
--    their form answers. Tickets anonymised before this get the same once.

CREATE OR REPLACE FUNCTION public.apply_user_asset_usage_delta() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  delta bigint := 0;
  uid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'ready' THEN
      UPDATE public.user_storage_usage
      SET used_bytes = GREATEST(used_bytes - OLD.size_bytes, 0), updated_at = now()
      WHERE user_id = OLD.user_id;
    END IF;
    RETURN NULL;
  END IF;

  uid := NEW.user_id;
  IF NEW.status = 'ready' THEN delta := NEW.size_bytes; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'ready' THEN delta := delta - OLD.size_bytes; END IF;

  IF delta <> 0 THEN
    INSERT INTO public.user_storage_usage (user_id, used_bytes, updated_at)
    VALUES (uid, GREATEST(delta, 0), now())
    ON CONFLICT (user_id) DO UPDATE
      SET used_bytes = GREATEST(public.user_storage_usage.used_bytes + delta, 0),
          updated_at = now();
  END IF;

  RETURN NULL;
END;
$$;

-- A reply staff typed in the dashboard. The bot posts it as one embed with the
-- staff member's name on it (apps/discord-bot/src/http/routes/tickets.ts).
CREATE FUNCTION public.is_dashboard_ticket_reply(p_embeds jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_embeds->0->'author'->>'name' LIKE '% (via dashboard)', false)
$$;
REVOKE ALL ON FUNCTION public.is_dashboard_ticket_reply(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_dashboard_ticket_reply(jsonb) TO service_role;

-- Same body as 20270204100200_delete_user_data_by_user_id.sql plus the media
-- library, the bot's posts in their tickets and the form answers.
CREATE OR REPLACE FUNCTION public.delete_user_data_by_user_id(p_user_id uuid, p_reason text DEFAULT 'requested'::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_twitch_user_id text;
  v_discord_user_id text;
BEGIN
  SELECT id INTO v_user_id
  FROM public.users
  WHERE id = p_user_id;

  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Read the Twitch and Discord ids before the integration rows go.
  SELECT twitch_user_id INTO v_twitch_user_id
  FROM public.integrations_twitch
  WHERE user_id = v_user_id;

  SELECT discord_user_id INTO v_discord_user_id
  FROM public.integrations_discord
  WHERE user_id = v_user_id;

  PERFORM public.emit_platform_event(
    'user.deleted', v_user_id, p_actor_user_id,
    public.platform_event_identity(v_user_id) || jsonb_build_object(
      'reason', CASE WHEN p_reason IN ('requested', 'twitch_revoked', 'admin', 'inactive') THEN p_reason ELSE 'requested' END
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
  SET payload = public.strip_platform_event_text(payload, ARRAY['title', 'description', 'subject', 'contact', 'comment'])
  WHERE subject_user_id = v_user_id
    AND payload ?| ARRAY['title', 'description', 'subject', 'contact', 'comment'];

  -- A renamed ticket: 'from' and 'to' hold its old and new subject. Other
  -- ticket updates keep theirs (a priority, a category name).
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['from', 'to'])
  WHERE subject_user_id = v_user_id
    AND event_type = 'ticket.updated'
    AND payload->>'change' = 'renamed'
    AND payload ?| ARRAY['from', 'to'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymise rather than delete, so staff
  -- replies and the timeline still make sense.
  IF v_discord_user_id IS NOT NULL THEN
    -- The timeline of the tickets they opened: their feedback comment and the
    -- subjects of renames go, the rating and the entry stay. Before the
    -- opener is anonymised below, which is what finds their tickets.
    UPDATE public.discord_ticket_events e
    SET detail = e.detail - ARRAY['comment', 'from', 'to']
    FROM public.discord_tickets t
    WHERE t.id = e.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id
      AND e.type IN ('feedback_submitted', 'renamed');

    -- What the bot posted in their tickets: the ticket card repeats the form
    -- they filled in and carries their files, other posts name them. A reply
    -- staff sent from the dashboard is posted by the bot too, and stays.
    UPDATE public.discord_ticket_messages m
    SET content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
    FROM public.discord_tickets t
    WHERE t.id = m.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id
      AND m.author_is_bot
      AND NOT public.is_dashboard_ticket_reply(m.embeds);

    DELETE FROM public.discord_ticket_answers a
    USING public.discord_tickets t
    WHERE t.id = a.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id;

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

  -- Discord community data (F21). These tables are keyed by the Discord id
  -- with no foreign key to the account, so nothing cascades to them.
  -- Members without a StreamWizard account are handled by the bot.
  IF v_discord_user_id IS NOT NULL THEN
    DELETE FROM public.discord_daily_activity WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_sessions WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_guild_members WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_rename_blocks WHERE discord_user_id = v_discord_user_id;
    -- Blocks they placed on other members stay, without their name.
    UPDATE public.discord_voice_rename_blocks
    SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
    WHERE blocked_by_discord_user_id = v_discord_user_id;
    -- Settings changes they made stay in the audit trail, without their Discord id.
    UPDATE public.discord_settings_audit
    SET changed_by_discord_id = NULL
    WHERE changed_by_discord_id = v_discord_user_id;
  END IF;

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  -- Rows that hang on the Twitch channel. An account without a Twitch link has none.
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.pending_clips WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.stream_events WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.commands WHERE channel_id = v_twitch_user_id;
  END IF;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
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
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.vods WHERE broadcaster_id = v_twitch_user_id;
  END IF;
  -- One statement, so a folder and its subfolders go together.
  DELETE FROM public.clip_folders WHERE user_id = v_user_id;
  -- Media library. The files themselves are deleted before this runs.
  DELETE FROM public.user_assets WHERE user_id = v_user_id;
  DELETE FROM public.user_storage_usage WHERE user_id = v_user_id;
  DELETE FROM public.testimonials WHERE user_id = v_user_id;
  DELETE FROM public.feedback WHERE user_id = v_user_id;
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.system_events WHERE broadcaster_id = v_twitch_user_id;
  END IF;
  DELETE FROM public.irl_geo_track WHERE user_id = v_user_id;
  -- Their sessions and output keys go with the stream keys (ON DELETE CASCADE).
  DELETE FROM public.ingest_stream_keys WHERE user_id = v_user_id;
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

-- Tickets of accounts that were deleted before this. Their attachment lists
-- stay: they are the only record of the copies in the bucket, which go with
-- the ticket's folder 12 months after it closed.
UPDATE public.discord_ticket_messages m
SET content = '', embeds = '[]'::jsonb
FROM public.discord_tickets t
WHERE t.id = m.ticket_id
  AND t.opener_discord_user_id = 'deleted'
  AND m.author_is_bot
  AND (m.content <> '' OR m.embeds <> '[]'::jsonb)
  AND NOT public.is_dashboard_ticket_reply(m.embeds);

DELETE FROM public.discord_ticket_answers a
USING public.discord_tickets t
WHERE t.id = a.ticket_id
  AND t.opener_discord_user_id = 'deleted';
