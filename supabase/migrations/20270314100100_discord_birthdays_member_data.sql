-- What already deletes or finds a member's data does the same for birthdays.
-- Each function is its latest version with that one part added.

-- /privacy delete, and somebody who leaves.
CREATE OR REPLACE FUNCTION public.delete_discord_member_activity(
    p_guild_id text,
    p_user_id text,
    p_opt_out boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF p_opt_out THEN
        INSERT INTO public.discord_activity_opt_outs (guild_id, user_id)
        VALUES (p_guild_id, p_user_id)
        ON CONFLICT (guild_id, user_id) DO NOTHING;
    END IF;

    DELETE FROM public.discord_daily_activity WHERE guild_id = p_guild_id AND user_id = p_user_id;
    DELETE FROM public.discord_voice_sessions WHERE guild_id = p_guild_id AND user_id = p_user_id;
    DELETE FROM public.discord_guild_members WHERE guild_id = p_guild_id AND user_id = p_user_id;
    DELETE FROM public.discord_birthdays WHERE guild_id = p_guild_id AND discord_user_id = p_user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_discord_member_activity(text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_discord_member_activity(text, text, boolean) TO service_role;

-- Everybody who left while the bot was away.
CREATE OR REPLACE FUNCTION public.forget_departed_discord_members(p_guild_id text, p_member_ids text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- The bot is a member too, so a list without anybody is never right.
  IF COALESCE(cardinality(p_member_ids), 0) = 0 THEN
    RAISE EXCEPTION 'the member list of a server is never empty' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.discord_daily_activity a
  WHERE a.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = a.user_id);
  DELETE FROM public.discord_voice_sessions v
  WHERE v.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = v.user_id);
  DELETE FROM public.discord_guild_members g
  WHERE g.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = g.user_id);
  DELETE FROM public.discord_birthdays b
  WHERE b.guild_id = p_guild_id AND NOT EXISTS (SELECT 1 FROM unnest(p_member_ids) AS m(id) WHERE m.id = b.discord_user_id);
END;
$$;
REVOKE ALL ON FUNCTION public.forget_departed_discord_members(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forget_departed_discord_members(text, text[]) TO service_role;

-- An account that is deleted.
CREATE OR REPLACE FUNCTION public.delete_user_data_by_user_id(p_user_id uuid, p_reason text DEFAULT 'requested'::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_twitch_user_id text;
  v_discord_ids text[];
  v_guild_id text;
BEGIN
  -- Their Discord servers with everything in them. First of all: a server's
  -- row holds on to the sign-in account, also when the profile is gone already.
  FOR v_guild_id IN
    SELECT s.guild_id FROM public.discord_servers s WHERE s.user_id = p_user_id ORDER BY s.guild_id
  LOOP
    -- Another account can have taken it over since that list: the lock of
    -- link_discord_server() first, then whose it is now.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('discord_server:' || v_guild_id, 0));
    IF EXISTS (SELECT 1 FROM public.discord_servers s WHERE s.guild_id = v_guild_id AND s.user_id = p_user_id) THEN
      PERFORM public.delete_discord_server_data(v_guild_id);
    END IF;
  END LOOP;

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

  v_discord_ids := public.discord_accounts_of_user(v_user_id);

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
  IF cardinality(v_discord_ids) > 0 THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
    WHERE event_type LIKE 'message.%'
      AND payload->>'discord_user_id' = ANY (v_discord_ids)
      AND NOT (payload ? 'text_purged');
  END IF;

  -- Feedback and ticket events: the text they wrote goes too. A ticket they
  -- opened as the other Discord account only names that one.
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['title', 'description', 'subject', 'contact', 'comment'])
  WHERE (subject_user_id = v_user_id OR payload->>'discord_user_id' = ANY (v_discord_ids))
    AND payload ?| ARRAY['title', 'description', 'subject', 'contact', 'comment'];

  -- A renamed ticket: 'from' and 'to' hold its old and new subject. Other
  -- ticket updates keep theirs (a priority, a category name).
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['from', 'to'])
  WHERE (subject_user_id = v_user_id OR payload->>'discord_user_id' = ANY (v_discord_ids))
    AND event_type = 'ticket.updated'
    AND payload->>'change' = 'renamed'
    AND payload ?| ARRAY['from', 'to'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymised, not deleted.
  IF cardinality(v_discord_ids) > 0 THEN
    PERFORM public.anonymise_discord_tickets(v_discord_ids);
  END IF;

  -- Discord community data (F21). These tables are keyed by the Discord id
  -- with no foreign key to the account, so nothing cascades to them.
  -- Members without a StreamWizard account are handled by the bot.
  IF cardinality(v_discord_ids) > 0 THEN
    DELETE FROM public.discord_daily_activity WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_sessions WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_guild_members WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_birthdays WHERE discord_user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_rename_blocks WHERE discord_user_id = ANY (v_discord_ids);
    -- Blocks they placed on other members stay, without their name.
    UPDATE public.discord_voice_rename_blocks
    SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
    WHERE blocked_by_discord_user_id = ANY (v_discord_ids);
    -- A voice channel of theirs that is still open: the bot needs the row to
    -- delete the channel once it is empty. The channel's own id stands in for
    -- the owner. Nobody has that id, so whoever is in there can claim it.
    UPDATE public.discord_voice_channels SET owner_discord_user_id = channel_id
    WHERE owner_discord_user_id = ANY (v_discord_ids);
    -- And the lists of whom other owners keep out.
    UPDATE public.discord_voice_channels
    SET banned_user_ids = ARRAY(SELECT id FROM unnest(banned_user_ids) id WHERE id <> ALL (v_discord_ids))
    WHERE banned_user_ids && v_discord_ids;
    UPDATE public.discord_voice_owner_prefs
    SET banned_user_ids = ARRAY(SELECT id FROM unnest(banned_user_ids) id WHERE id <> ALL (v_discord_ids))
    WHERE banned_user_ids && v_discord_ids;
    -- Settings changes they made stay in the audit trail, without their Discord id.
    UPDATE public.discord_settings_audit
    SET changed_by_discord_id = NULL
    WHERE changed_by_discord_id = ANY (v_discord_ids);
  END IF;

  -- What they are in other streamers' servers. Their links go, and the roles we
  -- gave them are taken back: those grants keep the Discord id until the role
  -- is off, and are deleted 7 days later.
  PERFORM public.unlink_discord_viewer(p_discord_user_id => id) FROM unnest(v_discord_ids) id;
  PERFORM public.end_discord_role_grants(p_discord_user_id => id) FROM unnest(v_discord_ids) id;
  IF v_twitch_user_id IS NOT NULL THEN
    PERFORM public.unlink_discord_viewer(p_twitch_user_id => v_twitch_user_id);
    PERFORM public.end_discord_role_grants(p_twitch_user_id => v_twitch_user_id);
  END IF;
  DELETE FROM public.discord_role_grants
  WHERE state = 'done' AND (discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id);
  UPDATE public.discord_role_grants SET twitch_user_id = NULL
  WHERE twitch_user_id IS NOT NULL
    AND (discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id);
  DELETE FROM public.discord_role_marks WHERE discord_user_id = ANY (v_discord_ids);
  DELETE FROM public.viewer_queue_entries WHERE discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id;
  -- Joins stay as a count, and invite links stay without who made them.
  UPDATE public.discord_invite_joins SET discord_user_id = NULL WHERE discord_user_id = ANY (v_discord_ids);
  UPDATE public.discord_invite_links SET inviter_discord_user_id = NULL
  WHERE inviter_discord_user_id = ANY (v_discord_ids);
  -- A server of another account that they added the bot to: with nobody left to
  -- check for Manage Server it has lost its access, and stops. Its owner adds
  -- the bot again to go on.
  UPDATE public.discord_servers
  SET added_by_discord_user_id = NULL, access_lost_at = COALESCE(access_lost_at, now())
  WHERE added_by_discord_user_id = ANY (v_discord_ids);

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
  -- Their sessions go with the plugin instances (ON DELETE CASCADE).
  DELETE FROM public.obs_plugin_instances WHERE user_id = v_user_id;
  DELETE FROM public.viewer_states WHERE user_id = v_user_id;
  DELETE FROM public.viewer_state_definitions WHERE user_id = v_user_id;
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
REVOKE ALL ON FUNCTION public.delete_user_data_by_user_id(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data_by_user_id(uuid, text, uuid) TO service_role;

-- Where a file of the media library is used: the birthday message can have pictures too.
CREATE OR REPLACE FUNCTION public.user_asset_uses(p_user_id uuid, p_asset_ids uuid[])
RETURNS TABLE (kind text, id uuid, name text, guild_id text, server_name text, asset_ids uuid[])
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- MATERIALIZED: the content is turned into text once, not once per file.
  WITH places AS MATERIALIZED (
    SELECT 'overlay' AS kind, s.id, s.name, NULL::text AS guild_id, NULL::text AS server_name, i.config::text AS content
    FROM public.overlay_scenes s
    JOIN public.overlay_items i ON i.scene_id = s.id
    WHERE s.user_id = p_user_id
    UNION ALL
    SELECT 'overlay', s.id, s.name, NULL, NULL, w.field_values::text
    FROM public.overlay_scenes s
    JOIN public.overlay_items i ON i.scene_id = s.id
    JOIN public.overlay_widget_instances w ON w.overlay_item_id = i.id
    WHERE s.user_id = p_user_id
    UNION ALL
    SELECT 'widget', w.id, w.name, NULL, NULL,
      concat_ws(' ', w.html, w.js, w.extra_css, w.fields::text, w.preview_url)
    FROM public.overlay_widgets w
    WHERE w.user_id = p_user_id
    UNION ALL
    SELECT 'workflow', w.id, w.name, NULL, NULL, r.definition::text
    FROM public.workflows w
    JOIN public.workflow_revisions r ON r.workflow_id = w.id AND r.version = w.current_version
    WHERE w.user_id = p_user_id
    UNION ALL
    SELECT 'discord_message', m.id, m.name, d.guild_id, d.name, concat_ws(' ', m.draft::text, m.published::text)
    FROM public.discord_servers d
    JOIN public.discord_built_messages m ON m.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_welcome', NULL, NULL, d.guild_id, d.name, s.welcome_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_leave', NULL, NULL, d.guild_id, d.name, s.leave_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_boost', NULL, NULL, d.guild_id, d.name, s.boost_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_birthday', NULL, NULL, d.guild_id, d.name, s.birthday_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, p.panel::text
    FROM public.discord_servers d
    JOIN public.discord_ticket_panels p ON p.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, concat_ws(' ', t.panel::text, t.messages::text)
    FROM public.discord_servers d
    JOIN public.discord_ticket_settings t ON t.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, c.opening_message::text
    FROM public.discord_servers d
    JOIN public.discord_ticket_categories c ON c.guild_id = d.guild_id
    WHERE d.user_id = p_user_id AND c.archived_at IS NULL
  )
  SELECT p.kind, p.id, p.name, p.guild_id, p.server_name, array_agg(DISTINCT a.id)
  FROM places p
  JOIN unnest(p_asset_ids) AS a(id) ON strpos(p.content, '/' || a.id::text || '/') > 0
  GROUP BY p.kind, p.id, p.name, p.guild_id, p.server_name
  ORDER BY p.kind, lower(p.name), p.id, p.guild_id;
$$;
REVOKE ALL ON FUNCTION public.user_asset_uses(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_asset_uses(uuid, uuid[]) TO service_role;
