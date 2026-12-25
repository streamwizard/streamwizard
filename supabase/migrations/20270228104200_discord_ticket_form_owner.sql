-- Whose form a ticket holds, kept apart from who the ticket belongs to now.
--
-- A ticket can be handed to another member. The conversation goes on with the
-- new opener, and what the form holds (the subject, the description, the
-- answers and the files) stays of the person the ticket was opened for. The
-- account deletion, the 12-month purge and "Download my data" go by these
-- columns for the form, and by the opener for the rest.
SET lock_timeout = '10s';

ALTER TABLE public.discord_tickets
  ADD COLUMN form_discord_user_id text,
  ADD COLUMN form_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL;
COMMENT ON COLUMN public.discord_tickets.form_discord_user_id IS
  'Discord account the ticket was opened for: the subject, description, answers and files of the form are theirs. Stays when the ticket is handed to somebody else. Null once that person''s data is removed.';
COMMENT ON COLUMN public.discord_tickets.form_user_id IS
  'The StreamWizard account of form_discord_user_id when the ticket was opened, if it had one, like opener_user_id';

CREATE FUNCTION public.set_ticket_form_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.form_discord_user_id := NEW.opener_discord_user_id;
  NEW.form_user_id := NEW.opener_user_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.set_ticket_form_owner() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discord_tickets_form_owner BEFORE INSERT ON public.discord_tickets
  FOR EACH ROW WHEN (NEW.form_discord_user_id IS NULL) EXECUTE FUNCTION public.set_ticket_form_owner();

-- A post of the bot that shows the form: the ticket card, which is the last
-- embed of the ticket's first message, or the files that came with the form.
-- The bot posts no other files in a ticket.
CREATE FUNCTION public.is_ticket_form_post(p_embeds jsonb, p_attachments jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_attachments <> '[]'::jsonb OR coalesce(p_embeds->-1->'author'->>'name' ~ '^Ticket #[0-9]+$', false)
$$;
REVOKE ALL ON FUNCTION public.is_ticket_form_post(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_ticket_form_post(jsonb, jsonb) TO service_role;

-- The tickets there are now: the form is the opener's. One that was handed over
-- has its first opener in its timeline, or, when staff opened it for them or the
-- timeline doesn't say, in the mention its card starts with. That isn't a change
-- to the ticket, so updated_at stays as it is.
ALTER TABLE public.discord_tickets DISABLE TRIGGER discord_tickets_updated_at;
UPDATE public.discord_tickets t
SET form_discord_user_id = f.discord_user_id,
    form_user_id = CASE
      WHEN f.discord_user_id = t.opener_discord_user_id THEN t.opener_user_id
      -- In a streamer's server a ticket is never tied to an account.
      WHEN EXISTS (SELECT 1 FROM public.discord_servers s WHERE s.guild_id = t.guild_id) THEN NULL
      ELSE (SELECT d.user_id FROM public.integrations_discord d WHERE d.discord_user_id = f.discord_user_id)
    END
FROM (
  SELECT o.id, coalesce(
    CASE WHEN EXISTS (SELECT 1 FROM public.discord_ticket_events e WHERE e.ticket_id = o.id AND e.type = 'transferred') THEN coalesce(
      (SELECT e.actor_discord_id FROM public.discord_ticket_events e
       WHERE e.ticket_id = o.id AND e.type = 'opened' AND e.actor_discord_id IS DISTINCT FROM o.created_by_discord_user_id
       ORDER BY e.created_at LIMIT 1),
      (SELECT substring(m.content FROM '^<@([0-9]+)>') FROM public.discord_ticket_messages m
       WHERE m.ticket_id = o.id AND m.author_is_bot AND public.is_ticket_form_post(m.embeds, '[]') AND m.content LIKE '<@%'
       ORDER BY m.created_at LIMIT 1))
    END,
    o.opener_discord_user_id) AS discord_user_id
  FROM public.discord_tickets o
  WHERE o.opener_discord_user_id <> 'deleted'
) f
WHERE f.id = t.id;

-- Tickets that were handed over by somebody who deleted their account before
-- this: their form goes now too. It was them when the timeline no longer names
-- who opened the ticket and the card doesn't say that staff did. The attachment
-- lists stay, like in 20270224100000: they are the only record of the copies in
-- the bucket, which go with the ticket's folder 12 months after it closed.
UPDATE public.discord_tickets t
SET form_discord_user_id = 'deleted', form_user_id = NULL
WHERE EXISTS (SELECT 1 FROM public.discord_ticket_events e WHERE e.ticket_id = t.id AND e.type = 'transferred')
  AND EXISTS (SELECT 1 FROM public.discord_ticket_events e
              WHERE e.ticket_id = t.id AND e.type = 'opened' AND e.actor_discord_id IS NULL AND e.actor_name = 'Deleted user')
  AND EXISTS (SELECT 1 FROM public.discord_ticket_messages m
              WHERE m.ticket_id = t.id AND m.author_is_bot AND public.is_ticket_form_post(m.embeds, '[]')
                AND m.content LIKE '<@%' AND m.content NOT LIKE '%Opened by <@%> on their behalf.%');
UPDATE public.discord_ticket_events e SET detail = e.detail - ARRAY['from', 'to']
FROM public.discord_tickets t
WHERE t.id = e.ticket_id AND t.form_discord_user_id = 'deleted' AND e.type = 'renamed';
UPDATE public.discord_ticket_messages m SET content = '', embeds = '[]'::jsonb
FROM public.discord_tickets t
WHERE t.id = m.ticket_id AND t.form_discord_user_id = 'deleted' AND m.author_is_bot AND NOT public.is_dashboard_ticket_reply(m.embeds);
DELETE FROM public.discord_ticket_answers a USING public.discord_tickets t
WHERE t.id = a.ticket_id AND t.form_discord_user_id = 'deleted';
UPDATE public.discord_tickets
SET form_discord_user_id = NULL, subject = 'Removed', description = '', references_message_url = NULL, close_reason = NULL
WHERE form_discord_user_id = 'deleted';
ALTER TABLE public.discord_tickets ENABLE TRIGGER discord_tickets_updated_at;

-- Takes somebody out of every ticket, by their Discord accounts. Anonymised, not
-- deleted, so staff replies and the timeline still make sense. A ticket that was
-- handed over holds two people: the form goes with the one it was opened for,
-- and each of them takes their own messages along. The files in the bucket are
-- not in here: the app deletes those first (deleteTicketAttachments).
CREATE FUNCTION public.anonymise_discord_tickets(p_discord_user_ids text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  -- Tickets with their form.
  v_forms uuid[] := ARRAY(
    SELECT t.id FROM public.discord_tickets t WHERE t.form_discord_user_id = ANY (p_discord_user_ids));
  -- And every ticket that is or was theirs.
  v_tickets uuid[] := v_forms || ARRAY(
    SELECT t.id FROM public.discord_tickets t WHERE t.opener_discord_user_id = ANY (p_discord_user_ids)
    UNION
    SELECT e.ticket_id FROM public.discord_ticket_events e
    WHERE e.type = 'transferred' AND e.target_discord_id = ANY (p_discord_user_ids));
  -- Tickets that got another subject while they were theirs after a handover:
  -- it's about them, not from the form. Also when they handed the ticket on.
  v_renamed uuid[];
  -- The ones of those that still have that subject.
  v_subjects uuid[];
BEGIN
  SELECT array_agg(DISTINCT r.ticket_id), array_agg(DISTINCT r.ticket_id) FILTER (WHERE r.is_last)
  INTO v_renamed, v_subjects
  FROM (
    SELECT e.ticket_id,
      row_number() OVER (PARTITION BY e.ticket_id ORDER BY e.created_at DESC) = 1 AS is_last,
      (SELECT h.target_discord_id FROM public.discord_ticket_events h
       WHERE h.ticket_id = e.ticket_id AND h.type = 'transferred' AND h.created_at <= e.created_at
       ORDER BY h.created_at DESC LIMIT 1) AS holder
    FROM public.discord_ticket_events e
    WHERE e.type = 'renamed' AND e.ticket_id = ANY (v_tickets)
  ) r
  WHERE r.holder = ANY (p_discord_user_ids);

  -- The event log repeats the subject, also with what happened after a ticket was handed over.
  IF cardinality(v_forms || v_renamed) > 0 THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload,
      CASE WHEN payload->>'change' = 'renamed' THEN ARRAY['subject', 'from', 'to'] ELSE ARRAY['subject'] END)
    WHERE event_type LIKE 'ticket.%'
      AND payload->>'ticket_id' = ANY ((v_forms || v_renamed)::text[])
      AND payload ? 'subject';
  END IF;

  -- The timeline: their feedback comment and the subjects of renames go, the
  -- rating and the entries stay.
  UPDATE public.discord_ticket_events e
  SET detail = e.detail - 'comment'
  FROM public.discord_tickets t
  WHERE t.id = e.ticket_id
    AND t.opener_discord_user_id = ANY (p_discord_user_ids)
    AND e.type = 'feedback_submitted';
  UPDATE public.discord_ticket_events
  SET detail = detail - ARRAY['from', 'to']
  WHERE type = 'renamed' AND ticket_id = ANY (v_forms || v_renamed);

  -- What the bot posted in their tickets names them, and the ticket card repeats
  -- the form and carries its files. A form that is somebody else's stays. So
  -- does a reply staff sent from the dashboard, which the bot posts too.
  UPDATE public.discord_ticket_messages
  SET content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
  WHERE ticket_id = ANY (v_tickets)
    AND author_is_bot
    AND NOT public.is_dashboard_ticket_reply(embeds)
    AND (ticket_id = ANY (v_forms) OR NOT public.is_ticket_form_post(embeds, attachments));
  -- The card's title follows the subject.
  UPDATE public.discord_ticket_messages
  SET embeds = jsonb_set(embeds, '{-1,title}', '"Removed"')
  WHERE ticket_id = ANY (v_subjects)
    AND author_is_bot
    AND public.is_ticket_form_post(embeds, '[]');

  DELETE FROM public.discord_ticket_answers WHERE ticket_id = ANY (v_forms);

  UPDATE public.discord_ticket_messages
  SET author_discord_id = NULL, author_name = 'Deleted user', author_avatar_url = NULL,
      content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
  WHERE author_discord_id = ANY (p_discord_user_ids);

  UPDATE public.discord_ticket_events
  SET actor_discord_id = NULL, actor_name = 'Deleted user'
  WHERE actor_discord_id = ANY (p_discord_user_ids);

  UPDATE public.discord_tickets
  SET form_discord_user_id = NULL, form_user_id = NULL,
      subject = 'Removed', description = '', references_message_url = NULL, close_reason = NULL
  WHERE id = ANY (v_forms);

  UPDATE public.discord_tickets SET subject = 'Removed' WHERE id = ANY (v_subjects);

  UPDATE public.discord_tickets
  SET opener_discord_user_id = 'deleted', opener_name = 'Deleted user',
      close_reason = NULL, feedback_comment = NULL
  WHERE opener_discord_user_id = ANY (p_discord_user_ids);

  UPDATE public.discord_tickets
  SET claimed_by_discord_user_id = NULL, claimed_by_name = 'Deleted user'
  WHERE claimed_by_discord_user_id = ANY (p_discord_user_ids);

  UPDATE public.discord_tickets
  SET closed_by_discord_user_id = NULL, closed_by_name = 'Deleted user', close_reason = NULL
  WHERE closed_by_discord_user_id = ANY (p_discord_user_ids);

  UPDATE public.discord_tickets
  SET close_requested_by = NULL
  WHERE close_requested_by = ANY (p_discord_user_ids);

  UPDATE public.discord_tickets
  SET created_by_discord_user_id = NULL
  WHERE created_by_discord_user_id = ANY (p_discord_user_ids);

  DELETE FROM public.discord_ticket_members WHERE discord_user_id = ANY (p_discord_user_ids);

  UPDATE public.discord_ticket_members SET added_by_discord_user_id = NULL
  WHERE added_by_discord_user_id = ANY (p_discord_user_ids);

  UPDATE public.discord_ticket_events
  SET target_discord_id = NULL, target_name = 'Deleted user'
  WHERE target_discord_id = ANY (p_discord_user_ids);
END;
$$;
REVOKE ALL ON FUNCTION public.anonymise_discord_tickets(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymise_discord_tickets(text[]) TO service_role;

-- Blanked the answers when a ticket lost its opener. The deletion and the purge
-- delete the answers themselves, and they go by whose form it is.
DROP TRIGGER discord_tickets_anonymise_answers ON public.discord_tickets;
DROP FUNCTION public.anonymise_ticket_answers();

-- Same body as 20270228103000_account_deletion_discord_servers.sql, with the
-- tickets in the function above.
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

-- Same body as 20270205100100_discord_ticket_purge_personal_data.sql plus whose form it was.
CREATE OR REPLACE FUNCTION public.purge_old_discord_ticket_transcripts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH expired AS (
    SELECT id FROM public.discord_tickets
    WHERE status = 'closed'
      AND closed_at < now() - interval '12 months'
      AND transcript_purged_at IS NULL
  ), purged_messages AS (
    DELETE FROM public.discord_ticket_messages WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_events AS (
    DELETE FROM public.discord_ticket_events WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_answers AS (
    DELETE FROM public.discord_ticket_answers WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_members AS (
    DELETE FROM public.discord_ticket_members WHERE ticket_id IN (SELECT id FROM expired)
  )
  UPDATE public.discord_tickets
  SET transcript_purged_at = now(), close_reason = NULL, feedback_comment = NULL,
      subject = 'Removed', description = '', references_message_url = NULL,
      opener_discord_user_id = 'deleted', opener_name = 'Removed', opener_user_id = NULL,
      form_discord_user_id = NULL, form_user_id = NULL,
      close_requested_by = NULL
  WHERE id IN (SELECT id FROM expired);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

RESET lock_timeout;
