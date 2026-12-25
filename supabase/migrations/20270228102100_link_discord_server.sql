-- Who owns a server, and deleting everything we keep about one.

-- Alerts, clips and timed messages of a server that comes back start from now:
-- what happened while the bot was away isn't posted afterwards.
CREATE FUNCTION public.restart_discord_posting(p_guild_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.discord_alert_targets SET post_from = now() WHERE guild_id = p_guild_id;
  UPDATE public.discord_clip_rules SET post_from = now() WHERE guild_id = p_guild_id;

  -- A message that had to go out once, in that time, is switched off.
  UPDATE public.discord_message_schedules
  SET enabled = false, claimed_at = NULL, attempts = 0, first_tried_at = NULL
  WHERE guild_id = p_guild_id AND enabled AND next_run_at <= now() AND every_minutes IS NULL;

  -- The others go to their next moment. Whole days are counted in local time,
  -- so 20:00 stays 20:00 when the clocks change. On a day that skips the time
  -- there is no moment. nextScheduleRun() in packages/supabase counts the same.
  UPDATE public.discord_message_schedules s
  SET next_run_at = CASE
        WHEN s.every_minutes % 1440 = 0 THEN (
          SELECT min(t.wall AT TIME ZONE s.timezone) FROM (
            SELECT s.next_run_at AT TIME ZONE s.timezone + times * make_interval(days => s.every_minutes / 1440) AS wall
            FROM (SELECT floor(extract(epoch FROM now() - s.next_run_at) / 60 / s.every_minutes)::integer AS n) missed,
              generate_series(greatest(missed.n, 1), missed.n + 10) times
          ) t
          WHERE t.wall AT TIME ZONE s.timezone > now()
            AND t.wall AT TIME ZONE s.timezone AT TIME ZONE s.timezone = t.wall)
        ELSE s.next_run_at + make_interval(mins => s.every_minutes)
          * (floor(extract(epoch FROM now() - s.next_run_at) / 60 / s.every_minutes) + 1)
      END,
      claimed_at = NULL, attempts = 0, first_tried_at = NULL
  WHERE s.guild_id = p_guild_id AND s.next_run_at <= now() AND s.every_minutes IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.restart_discord_posting(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restart_discord_posting(text) TO service_role;

-- Gives a server to an account, after the caller checked with Discord that this
-- person may manage it, and that it isn't StreamWizard's own server. Answers:
--   linked             the server is theirs (new, or theirs already)
--   own_other_account  another account has it and the bot works there: refuse
--   needs_cleanup      another account had it. Delete its ticket files, then
--                      call this again with p_files_deleted: that deletes its
--                      data and links the server in one go
--   blocked            staff switched the bot off for this server
-- One server too many for the plan raises the limit error of
-- check_discord_server_cap(), also instead of needs_cleanup.
--
-- A new owner inherits nothing, with one exception. While the bot is still in
-- the server, the roles it gave for the last owner have to come off, and only
-- these rows know which ones: they stay, as 'take', until the worker did it.
CREATE FUNCTION public.link_discord_server(
  p_guild_id text,
  p_user_id uuid,
  p_name text,
  p_added_by_discord_user_id text,
  p_icon_hash text DEFAULT NULL,
  p_files_deleted boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_server public.discord_servers;
  v_given public.discord_role_grants[] := '{}';
BEGIN
  -- One at a time per server, so of two accounts the second sees the first.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('discord_server:' || p_guild_id, 0));

  IF EXISTS (SELECT 1 FROM public.discord_blocked_servers b WHERE b.guild_id = p_guild_id) THEN
    RETURN 'blocked';
  END IF;

  SELECT * INTO v_server FROM public.discord_servers s WHERE s.guild_id = p_guild_id FOR UPDATE;

  IF v_server.user_id <> p_user_id THEN
    IF v_server.removed_at IS NULL AND v_server.access_lost_at IS NULL THEN
      RETURN 'own_other_account';
    ELSIF NOT p_files_deleted THEN
      -- One server too many is refused before anything is deleted.
      PERFORM public.check_discord_server_cap(p_user_id, p_guild_id);
      RETURN 'needs_cleanup';
    END IF;
    -- What the bot left behind when it was taken out stays with the members.
    IF v_server.removed_at IS NULL THEN
      v_given := ARRAY(
        SELECT DISTINCT ON (g.discord_user_id, g.role_id) g
        FROM public.discord_role_grants g
        WHERE g.guild_id = p_guild_id AND g.already_had IS FALSE AND g.state IN ('give', 'active', 'take')
        ORDER BY g.discord_user_id, g.role_id, g.claimed_at DESC NULLS LAST, g.id);
    END IF;
    PERFORM public.delete_discord_server_data(p_guild_id);
    v_server := NULL;
  END IF;

  IF v_server.guild_id IS NULL THEN
    INSERT INTO public.discord_servers (guild_id, user_id, name, icon_hash, added_by_discord_user_id)
    VALUES (p_guild_id, p_user_id, p_name, p_icon_hash, p_added_by_discord_user_id);
    INSERT INTO public.discord_server_settings (guild_id) VALUES (p_guild_id);
    -- With the claim: a role that is being put on right now comes off after that.
    INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, source_key, state, already_had, claimed_at)
    SELECT g.guild_id, g.discord_user_id, g.role_id, g.source, g.source_key, 'take', false, g.claimed_at FROM unnest(v_given) g;
    RETURN 'linked';
  END IF;

  UPDATE public.discord_servers
  SET name = p_name, icon_hash = p_icon_hash, added_by_discord_user_id = p_added_by_discord_user_id,
      added_at = now(), access_lost_at = NULL, ended_at = NULL, removed_at = NULL
  WHERE guild_id = p_guild_id;
  -- Adding the bot again to change its permissions doesn't move anything.
  IF num_nonnulls(v_server.removed_at, v_server.access_lost_at, v_server.ended_at) > 0 THEN
    PERFORM public.restart_discord_posting(p_guild_id);
  END IF;
  RETURN 'linked';
END;
$$;
REVOKE ALL ON FUNCTION public.link_discord_server(text, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_discord_server(text, uuid, text, text, text, boolean) TO service_role;

-- Deletes every row we keep about a streamer's server, the server itself last.
-- Ticket files are not in the database: delete the server's folder first,
-- because after this nothing knows the server any more.
--
-- With p_only_if_gone a server that came back since the caller looked is left
-- alone: false, and nothing is deleted. Gone: the bot isn't in it any more, or
-- its owner can no longer manage it.
--
-- Refuses a server without a discord_servers row with errcode P0002, so it can
-- never empty StreamWizard's own server. A block (discord_blocked_servers) stays.
--
-- Tables that point at discord_servers go with it (ON DELETE CASCADE). The
-- older ones only hold a guild_id and are listed here;
-- discord_server_data.test.sql fails for a table with a guild_id that is
-- neither.
CREATE FUNCTION public.delete_discord_server_data(p_guild_id text, p_only_if_gone boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_server public.discord_servers;
BEGIN
  -- The same lock as link_discord_server().
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('discord_server:' || p_guild_id, 0));
  SELECT * INTO v_server FROM public.discord_servers s WHERE s.guild_id = p_guild_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no discord server % to delete', p_guild_id USING ERRCODE = 'no_data_found';
  END IF;
  IF p_only_if_gone AND v_server.removed_at IS NULL AND v_server.access_lost_at IS NULL THEN
    RETURN false;
  END IF;

  -- Tickets, with their messages, events, members and answers. They hold on to
  -- their category and product, so those come after.
  DELETE FROM public.discord_tickets WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_ticket_categories WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_ticket_products WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_ticket_tags WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_ticket_settings WHERE guild_id = p_guild_id;

  DELETE FROM public.discord_voice_channels WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_voice_owner_prefs WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_voice_hubs WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_voice_rename_blocks WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_voice_sessions WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_voice_settings WHERE guild_id = p_guild_id;

  DELETE FROM public.discord_daily_activity WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_activity_ignored_channels WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_activity_opt_outs WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_activity_settings WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_guild_members WHERE guild_id = p_guild_id;

  DELETE FROM public.discord_announcements WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_built_messages WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_command_permissions WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_log_event_settings WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_settings_audit WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_guild_settings WHERE guild_id = p_guild_id;

  -- Before the server: the cascade would delete the role rules first, and those
  -- end the grants they made.
  DELETE FROM public.discord_role_grants WHERE guild_id = p_guild_id;
  DELETE FROM public.discord_servers WHERE guild_id = p_guild_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_discord_server_data(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_discord_server_data(text, boolean) TO service_role;
