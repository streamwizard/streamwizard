-- The limits of public.discord_plan_limits, held by the database for every
-- role: these tables are written with the service role, by several apps. And
-- one of Discord's own: a menu fits 25 ticket subjects.
--
-- Only servers with a discord_servers row are held to them. StreamWizard's own
-- server has none, so its messages and voice hubs are never refused.
--
-- One too many is refused with errcode 23514 (check_violation), the message
-- 'discord limit reached: <column of discord_plan_limits, or ticket_subjects>'
-- and the allowed number in the detail. isDiscordLimitError() and
-- isTicketSubjectLimitError() in packages/supabase know it by that message, so
-- change both together.

SET lock_timeout = '10s';

-- Refuses a row when its server already has as many as the plan allows.
-- Arguments: the column of discord_plan_limits, optionally which rows count, as
-- a condition on t, and the number itself for a limit that isn't the plan's.
CREATE FUNCTION public.enforce_discord_row_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_limit CONSTANT text := TG_ARGV[0];
  c_counted CONSTANT text := coalesce(TG_ARGV[1], 'true');
  v_owner uuid;
  v_counts boolean;
  v_max integer := TG_ARGV[2];
  v_count bigint;
BEGIN
  SELECT s.user_id INTO v_owner FROM public.discord_servers s WHERE s.guild_id = NEW.guild_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  EXECUTE pg_catalog.format('SELECT %s FROM (SELECT ($1).*) t', c_counted) INTO v_counts USING NEW;
  IF NOT v_counts THEN
    RETURN NEW;
  END IF;
  -- A row that was already counted for this server adds nothing.
  IF TG_OP = 'UPDATE' AND OLD.guild_id = NEW.guild_id THEN
    EXECUTE pg_catalog.format('SELECT %s FROM (SELECT ($1).*) t', c_counted) INTO v_counts USING OLD;
    IF v_counts THEN
      RETURN NEW;
    END IF;
  END IF;

  -- One new row at a time per server, so two at once can't both pass the count.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(c_limit || ':' || NEW.guild_id, 0));

  IF v_max IS NULL THEN
    EXECUTE pg_catalog.format('SELECT ($1).%I', c_limit) INTO v_max USING public.discord_limits_for_user(v_owner);
  END IF;
  EXECUTE pg_catalog.format('SELECT count(*) FROM %I.%I t WHERE t.guild_id = $1 AND t.id <> $2 AND (%s)',
                            TG_TABLE_SCHEMA, TG_TABLE_NAME, c_counted)
    INTO v_count USING NEW.guild_id, NEW.id;

  IF v_count >= coalesce(v_max, 0) THEN
    RAISE EXCEPTION 'discord limit reached: %', c_limit
      USING ERRCODE = 'check_violation', DETAIL = coalesce(v_max, 0)::text;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_discord_row_cap() FROM PUBLIC, anon, authenticated;

-- The same for servers per account: refuses when this account has no room for
-- this server too. A server the bot left doesn't count.
CREATE FUNCTION public.check_discord_server_cap(p_user_id uuid, p_guild_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max integer;
  v_count bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('max_servers:' || p_user_id::text, 0));

  SELECT l.max_servers INTO v_max FROM public.discord_limits_for_user(p_user_id) l;
  SELECT count(*) INTO v_count
  FROM public.discord_servers s
  WHERE s.user_id = p_user_id AND s.removed_at IS NULL AND s.guild_id <> p_guild_id;

  IF v_count >= coalesce(v_max, 0) THEN
    RAISE EXCEPTION 'discord limit reached: max_servers'
      USING ERRCODE = 'check_violation', DETAIL = coalesce(v_max, 0)::text;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.check_discord_server_cap(uuid, text) FROM PUBLIC, anon, authenticated;

-- Also runs when a server comes back or goes to another account.
CREATE FUNCTION public.enforce_discord_server_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.removed_at IS NULL
     AND (TG_OP = 'INSERT' OR OLD.removed_at IS NOT NULL OR OLD.user_id <> NEW.user_id) THEN
    PERFORM public.check_discord_server_cap(NEW.user_id, NEW.guild_id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_discord_server_cap() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER discord_servers_plan_cap
  BEFORE INSERT OR UPDATE OF removed_at, user_id ON public.discord_servers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_server_cap();

CREATE TRIGGER discord_alert_targets_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id, is_own ON public.discord_alert_targets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_alert_targets', 'NOT t.is_own');

CREATE TRIGGER discord_clip_rules_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_clip_rules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_clip_rules');

-- Follower, subscriber, VIP and moderator roles are free: there is one of each.
CREATE TRIGGER discord_role_rules_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id, kind ON public.discord_role_rules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_reward_roles', 't.kind = ''reward''');

CREATE TRIGGER discord_ticket_panels_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_ticket_panels
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_ticket_panels');

CREATE TRIGGER discord_message_schedules_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_message_schedules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_message_schedules');

CREATE TRIGGER discord_stat_channels_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_stat_channels
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_stat_channels');

-- Older tables, which our own server uses too.
CREATE TRIGGER discord_built_messages_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_built_messages
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_messages');

CREATE TRIGGER discord_voice_hubs_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id ON public.discord_voice_hubs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_voice_hubs');

-- TICKET_ACTIVE_LIMIT in packages/supabase is the same number. One that was
-- taken away stays for its old tickets, and doesn't count.
CREATE TRIGGER discord_ticket_categories_cap
  BEFORE INSERT OR UPDATE OF guild_id, archived_at ON public.discord_ticket_categories
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('ticket_subjects', 't.archived_at IS NULL', '25');

RESET lock_timeout;
