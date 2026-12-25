-- Linking and unlinking a viewer's Twitch and Discord account, who of a member
-- list is linked, and the one way a role grant ends before its time.

-- Ends open grants: one nobody worked on yet is deleted, a role we gave goes to
-- 'take' and the grants worker takes it off, and a role we didn't give stays
-- ('done'). A grant that was asked for again before its role was off waits in
-- 'give' while the role is still on, so that one is taken too. claimed_at is
-- left alone: a worker that is giving the role right now finishes that call
-- before another one takes it off.
CREATE FUNCTION public.end_discord_grants(p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
  v_changed integer;
BEGIN
  DELETE FROM public.discord_role_grants g
  WHERE g.id = ANY (p_ids)
    AND (g.state = 'waiting' OR (g.state = 'give' AND g.attempts = 0 AND g.already_had IS NULL));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  UPDATE public.discord_role_grants g
  SET state = CASE WHEN g.already_had IS FALSE THEN 'take' ELSE 'done' END,
      attempts = 0, next_attempt_at = now()
  WHERE g.id = ANY (p_ids) AND g.state IN ('give', 'active');
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  RETURN v_deleted + v_changed;
END;
$$;
REVOKE ALL ON FUNCTION public.end_discord_grants(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_discord_grants(uuid[]) TO service_role;

-- The same for every open grant that matches all given arguments. A person is
-- matched by either of their ids. Used when a switch goes off, a rule is
-- deleted, somebody unlinks or a server has ended. Returns how many.
CREATE FUNCTION public.end_discord_role_grants(
  p_guild_id text DEFAULT NULL,
  p_discord_user_id text DEFAULT NULL,
  p_twitch_user_id text DEFAULT NULL,
  p_role_id text DEFAULT NULL,
  p_rule_id uuid DEFAULT NULL,
  p_sources text[] DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  IF num_nonnulls(p_guild_id, p_discord_user_id, p_twitch_user_id, p_rule_id) = 0 THEN
    RAISE EXCEPTION 'name a server, a person or a rule' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN public.end_discord_grants(ARRAY(
    SELECT g.id FROM public.discord_role_grants g
    WHERE g.state IN ('waiting', 'give', 'active')
      AND (p_guild_id IS NULL OR g.guild_id = p_guild_id)
      AND (num_nonnulls(p_discord_user_id, p_twitch_user_id) = 0
           OR g.discord_user_id = p_discord_user_id OR g.twitch_user_id = p_twitch_user_id)
      AND (p_role_id IS NULL OR g.role_id = p_role_id)
      AND (p_rule_id IS NULL OR g.rule_id = p_rule_id)
      AND (p_sources IS NULL OR g.source = ANY (p_sources))
  ));
END;
$$;
REVOKE ALL ON FUNCTION public.end_discord_role_grants(text, text, text, text, uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_discord_role_grants(text, text, text, text, uuid, text[]) TO service_role;

-- A rule that is deleted, or gets another role, takes back what it gave.
CREATE FUNCTION public.end_discord_rule_grants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.end_discord_role_grants(p_rule_id => OLD.id);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION public.end_discord_rule_grants() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER discord_role_rules_end_grants_on_delete
  BEFORE DELETE ON public.discord_role_rules
  FOR EACH ROW EXECUTE FUNCTION public.end_discord_rule_grants();
CREATE TRIGGER discord_role_rules_end_grants_on_role_change
  BEFORE UPDATE OF role_id ON public.discord_role_rules
  FOR EACH ROW WHEN (NEW.role_id IS DISTINCT FROM OLD.role_id)
  EXECUTE FUNCTION public.end_discord_rule_grants();

-- Ends a link, found by one of its two ids: the roles it brought are taken
-- back in every server, and what is left of them forgets the Twitch account.
-- False: there was no link.
CREATE FUNCTION public.unlink_discord_viewer(
  p_discord_user_id text DEFAULT NULL,
  p_twitch_user_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.discord_viewer_links;
BEGIN
  IF num_nonnulls(p_discord_user_id, p_twitch_user_id) <> 1 THEN
    RAISE EXCEPTION 'name the Discord account or the Twitch account' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Their discord_server_viewers rows go with the link.
  DELETE FROM public.discord_viewer_links l
  WHERE l.discord_user_id = p_discord_user_id OR l.twitch_user_id = p_twitch_user_id
  RETURNING * INTO v_link;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM public.end_discord_role_grants(
    p_discord_user_id => v_link.discord_user_id,
    p_twitch_user_id => v_link.twitch_user_id,
    p_sources => ARRAY['twitch', 'reward', 'workflow']);
  UPDATE public.discord_role_grants
  SET twitch_user_id = NULL
  WHERE discord_user_id = v_link.discord_user_id AND twitch_user_id IS NOT NULL;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.unlink_discord_viewer(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unlink_discord_viewer(text, text) TO service_role;

-- Links the two accounts somebody just proved are theirs. The newest proof
-- wins: an older link of either account ends like unlink_discord_viewer().
-- True: this pair is new. False: it was linked already, only the names are
-- refreshed.
CREATE FUNCTION public.link_discord_viewer(
  p_discord_user_id text,
  p_twitch_user_id text,
  p_twitch_login text,
  p_twitch_display_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_servers text[];
BEGIN
  -- One link at a time per account, in a fixed order so two can't wait for each other.
  FOR v_key IN
    SELECT k FROM unnest(ARRAY['discord:' || p_discord_user_id, 'twitch:' || p_twitch_user_id]) k ORDER BY k
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('discord_viewer:' || v_key, 0));
  END LOOP;

  UPDATE public.discord_viewer_links
  SET twitch_login = p_twitch_login, twitch_display_name = p_twitch_display_name
  WHERE discord_user_id = p_discord_user_id AND twitch_user_id = p_twitch_user_id;
  IF FOUND THEN
    RETURN false;
  END IF;

  -- They are still in the same servers with another Twitch account.
  v_servers := ARRAY(
    SELECT v.guild_id FROM public.discord_server_viewers v WHERE v.discord_user_id = p_discord_user_id);
  PERFORM public.unlink_discord_viewer(p_discord_user_id => p_discord_user_id);
  PERFORM public.unlink_discord_viewer(p_twitch_user_id => p_twitch_user_id);

  INSERT INTO public.discord_viewer_links (discord_user_id, twitch_user_id, twitch_login, twitch_display_name)
  VALUES (p_discord_user_id, p_twitch_user_id, p_twitch_login, p_twitch_display_name);
  INSERT INTO public.discord_server_viewers (guild_id, discord_user_id)
  SELECT g, p_discord_user_id FROM unnest(v_servers) g;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.link_discord_viewer(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_discord_viewer(text, text, text, text) TO service_role;

-- Which of these Discord accounts are linked. For a server's whole member
-- list: too many ids for the address of a request. One value and not rows,
-- because the API cuts rows off at 1000.
CREATE FUNCTION public.linked_discord_users(p_discord_user_ids text[])
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(l.discord_user_id), '{}')
  FROM public.discord_viewer_links l
  WHERE l.discord_user_id = ANY (p_discord_user_ids);
$$;
REVOKE ALL ON FUNCTION public.linked_discord_users(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.linked_discord_users(text[]) TO service_role;
