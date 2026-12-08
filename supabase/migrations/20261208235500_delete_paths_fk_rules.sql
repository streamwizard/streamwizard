-- SW-538: every delete path for a user, a Twitch link, a VOD and a stream
-- key either succeeds without orphans or is refused on purpose.
--
-- 1. Foreign keys that had no ON DELETE rule (NO ACTION) now say what happens.
--    Each is re-added NOT VALID and validated after. In one migration this
--    saves nothing (the locks are held to commit); fine at these table sizes.
--    CASCADE: rows owned by the user or the stream go with it.
--    SET NULL: clips other users filed keep living without the VOD (SW-107);
--      a channel command stays when its default template is removed.
--    RESTRICT: billing rows (plans, subscriptions) are never removed by a
--      catalog delete.
-- 2. stream_events.stream_id is NOT NULL but was ON DELETE SET NULL, so
--    deleting a VOD with events failed (23502). Events belong to the stream:
--    CASCADE.
-- 3. delete_account_data(user id) holds the account wipe, so an account
--    without Twitch (Discord-only) gets the same wipe, ticket anonymisation
--    and user.deleted event. delete_user_data(twitch id) is now a wrapper.
--    It also removes the user's own Discord rows keyed by the snowflake.
--
-- Body otherwise unchanged from 20261208160100_drop_dead_tables.sql (SW-537).

-- 1 + 2: foreign keys ---------------------------------------------------------
ALTER TABLE public.clip_folders DROP CONSTRAINT IF EXISTS clip_folders_user_id_fkey,
  ADD CONSTRAINT clip_folders_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.clip_folders DROP CONSTRAINT IF EXISTS clip_folders_parent_folder_id_fkey,
  ADD CONSTRAINT clip_folders_parent_folder_id_fkey FOREIGN KEY (parent_folder_id) REFERENCES public.clip_folders(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.overlay_widgets DROP CONSTRAINT IF EXISTS overlay_widgets_user_id_fkey,
  ADD CONSTRAINT overlay_widgets_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.overlay_widget_instances DROP CONSTRAINT IF EXISTS overlay_widget_instances_user_id_fkey,
  ADD CONSTRAINT overlay_widget_instances_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.overlay_widget_library_entries DROP CONSTRAINT IF EXISTS overlay_widget_library_entries_user_id_fkey,
  ADD CONSTRAINT overlay_widget_library_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.vods DROP CONSTRAINT IF EXISTS vods_broadcaster_id_fkey,
  ADD CONSTRAINT vods_broadcaster_id_fkey FOREIGN KEY (broadcaster_id) REFERENCES public.integrations_twitch(twitch_user_id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.stream_events DROP CONSTRAINT IF EXISTS stream_events_stream_id_fkey,
  ADD CONSTRAINT stream_events_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES public.vods(stream_id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE public.stream_viewer_counts DROP CONSTRAINT IF EXISTS stream_viewer_counts_stream_id_fkey,
  ADD CONSTRAINT stream_viewer_counts_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES public.vods(stream_id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_video_id_fkey,
  ADD CONSTRAINT clips_video_id_fkey FOREIGN KEY (video_id) REFERENCES public.vods(video_id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commands DROP CONSTRAINT IF EXISTS commands_default_command_id_fkey,
  ADD CONSTRAINT commands_default_command_id_fkey FOREIGN KEY (default_command_id) REFERENCES public.default_chat_commands(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.plans DROP CONSTRAINT IF EXISTS plans_product_id_fkey,
  ADD CONSTRAINT plans_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE public.user_subscriptions DROP CONSTRAINT IF EXISTS user_subscriptions_plan_id_fkey,
  ADD CONSTRAINT user_subscriptions_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.plans(id) ON DELETE RESTRICT NOT VALID;

ALTER TABLE public.clip_folders VALIDATE CONSTRAINT clip_folders_user_id_fkey;
ALTER TABLE public.clip_folders VALIDATE CONSTRAINT clip_folders_parent_folder_id_fkey;
ALTER TABLE public.overlay_widgets VALIDATE CONSTRAINT overlay_widgets_user_id_fkey;
ALTER TABLE public.overlay_widget_instances VALIDATE CONSTRAINT overlay_widget_instances_user_id_fkey;
ALTER TABLE public.overlay_widget_library_entries VALIDATE CONSTRAINT overlay_widget_library_entries_user_id_fkey;
ALTER TABLE public.vods VALIDATE CONSTRAINT vods_broadcaster_id_fkey;
ALTER TABLE public.stream_events VALIDATE CONSTRAINT stream_events_stream_id_fkey;
ALTER TABLE public.stream_viewer_counts VALIDATE CONSTRAINT stream_viewer_counts_stream_id_fkey;
ALTER TABLE public.clips VALIDATE CONSTRAINT clips_video_id_fkey;
ALTER TABLE public.commands VALIDATE CONSTRAINT commands_default_command_id_fkey;
ALTER TABLE public.plans VALIDATE CONSTRAINT plans_product_id_fkey;
ALTER TABLE public.user_subscriptions VALIDATE CONSTRAINT user_subscriptions_plan_id_fkey;


-- 3: account wipe by user id ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_account_data(
  p_user_id uuid,
  p_reason text DEFAULT 'requested',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_twitch_user_id text;
  v_discord_user_id text;
BEGIN
  SELECT id INTO v_user_id FROM public.users WHERE id = p_user_id;
  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- NULL for an account without Twitch: the Twitch-keyed deletes match nothing.
  SELECT twitch_user_id INTO v_twitch_user_id
  FROM public.integrations_twitch
  WHERE user_id = v_user_id;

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


  -- SW-538: Discord rows keyed by the snowflake, not by our user id. Rows that
  -- protect other people stay: bans and rename blocks placed on this user, and
  -- discord_live_roles (the ledger the sweeper uses to take the role back,
  -- 20261028130800). A temp voice channel they own stays tracked by the bot
  -- with the owner anonymised, so it is still removed once it empties.
  IF v_discord_user_id IS NOT NULL THEN
    DELETE FROM public.discord_daily_activity WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_guild_members WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_sessions WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = v_discord_user_id;
    UPDATE public.discord_voice_rename_blocks
    SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
    WHERE blocked_by_discord_user_id = v_discord_user_id;
    -- Unique per channel: (guild_id, owner_discord_user_id) is a unique key.
    UPDATE public.discord_voice_channels SET owner_discord_user_id = 'deleted:' || channel_id
    WHERE owner_discord_user_id = v_discord_user_id;
  END IF;

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.pending_clips WHERE broadcaster_id = v_twitch_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  DELETE FROM public.stream_events WHERE broadcaster_id = v_twitch_user_id;
  DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = v_twitch_user_id;
  DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = v_twitch_user_id;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
  DELETE FROM public.commands WHERE channel_id = v_twitch_user_id;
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
  DELETE FROM public.vods WHERE broadcaster_id = v_twitch_user_id;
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

ALTER FUNCTION public.delete_account_data(uuid, text, uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.delete_account_data(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_account_data(uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_user_data(
  p_twitch_user_id text,
  p_reason text DEFAULT 'requested',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN public.delete_account_data(
    (SELECT user_id FROM public.integrations_twitch WHERE twitch_user_id = p_twitch_user_id),
    p_reason, p_actor_user_id
  );
END;
$$;

ALTER FUNCTION public.delete_user_data(text, text, uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.delete_user_data(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(text, text, uuid) TO service_role;
