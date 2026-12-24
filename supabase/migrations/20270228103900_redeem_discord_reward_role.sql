-- A redemption of a channel point reward that gives a role. One function, so
-- the redemption is counted and its days are saved together or not at all: the
-- same redemption can always be sent again.
--
-- Answers:
--   opened     they get the role once they are linked and in the server,
--              within 30 days
--   extended   they had it, or were waiting for it: the days are added to that
--   duplicate  this redemption was counted before
-- A rule that is deleted by now raises errcode P0002.
CREATE FUNCTION public.redeem_discord_reward_role(p_rule_id uuid, p_redemption_id text, p_twitch_user_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rule public.discord_role_rules;
  v_open public.discord_role_grants;
  v_source_key CONSTANT text := 'reward:' || p_redemption_id || ':' || p_rule_id;
  v_give_before CONSTANT timestamptz := now() + interval '30 days';
  -- The longest a role can be saved up for: the check on grant_days.
  v_most_days CONSTANT integer := 365;
BEGIN
  -- One redemption at a time per person and reward, so the second one of two
  -- that come together finds the grant of the first.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('discord_reward:' || p_rule_id || ':' || p_twitch_user_id, 0));

  -- Held until this is saved: a rule that gets another role ends the grants of the old one.
  SELECT * INTO v_rule FROM public.discord_role_rules r WHERE r.id = p_rule_id AND r.kind = 'reward' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reward rule % to give a role for', p_rule_id USING ERRCODE = 'no_data_found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.discord_role_grants g WHERE g.source_key = v_source_key) THEN
    RETURN 'duplicate';
  END IF;

  SELECT * INTO v_open FROM public.discord_role_grants g
  WHERE g.rule_id = p_rule_id AND g.twitch_user_id = p_twitch_user_id
    AND g.source = 'reward' AND g.state IN ('waiting', 'give', 'active')
  FOR UPDATE;

  -- With an open grant this redemption is only remembered, as a finished row.
  INSERT INTO public.discord_role_grants
    (guild_id, twitch_user_id, role_id, source, rule_id, source_key, state, grant_days, give_before)
  VALUES (v_rule.guild_id, p_twitch_user_id, v_rule.role_id, 'reward', p_rule_id, v_source_key,
    CASE WHEN v_open.id IS NULL THEN 'waiting' ELSE 'done' END, v_rule.grant_days, v_give_before);
  IF v_open.id IS NULL THEN
    RETURN 'opened';
  END IF;

  IF v_rule.grant_days IS NULL OR num_nonnulls(v_open.grant_days, v_open.expires_at) = 0 THEN
    -- Without an end, before or from now on: it stays.
    UPDATE public.discord_role_grants g
    SET grant_days = NULL, expires_at = NULL, give_before = greatest(g.give_before, v_give_before)
    WHERE g.id = v_open.id;
  ELSIF v_open.expires_at IS NOT NULL THEN
    UPDATE public.discord_role_grants g
    SET expires_at = greatest(g.expires_at, now()) + make_interval(days => v_rule.grant_days)
    WHERE g.id = v_open.id;
  ELSE
    -- Not given yet: the days start when it is.
    UPDATE public.discord_role_grants g
    SET grant_days = least(g.grant_days + v_rule.grant_days, v_most_days),
        give_before = greatest(g.give_before, v_give_before)
    WHERE g.id = v_open.id;
  END IF;
  RETURN 'extended';
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_discord_reward_role(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_discord_reward_role(uuid, text, text) TO service_role;
