-- A redemption of a reward that gives a role (20270227103900):
-- redeem_discord_reward_role() opens a grant or adds the days to the one there is.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d820000-0000-4000-8000-0000000000a1', 'discord-redeem@test.local', '{"provider":"email"}', '{}');
SELECT public.link_discord_server('982000000000000001', '5d820000-0000-4000-8000-0000000000a1', 'Server', '9829') \gset ignored_
INSERT INTO public.discord_role_rules (id, guild_id, kind, reward_id, role_id, grant_days) VALUES
  ('5d820000-0000-4000-8000-0000000000b1', '982000000000000001', 'reward', 'r1', '1', 7),
  ('5d820000-0000-4000-8000-0000000000b2', '982000000000000001', 'reward', 'r2', '2', NULL);
INSERT INTO public.discord_role_rules (id, guild_id, kind, role_id) VALUES
  ('5d820000-0000-4000-8000-0000000000b3', '982000000000000001', 'follower', '3');

CREATE FUNCTION pg_temp.redeem(p_redemption text, p_rule integer DEFAULT 1, p_twitch text DEFAULT 'swtest-982') RETURNS text LANGUAGE sql AS $$
  SELECT public.redeem_discord_reward_role(('5d820000-0000-4000-8000-0000000000b' || p_rule)::uuid, p_redemption, p_twitch)
$$;
-- The open grants, with their times in days from now.
CREATE FUNCTION pg_temp.open_grants() RETURNS TABLE (key text, state text, days integer, give_within numeric, ends_in numeric) LANGUAGE sql AS $$
  SELECT split_part(g.source_key, ':', 2), g.state, g.grant_days,
    round(extract(epoch FROM g.give_before - now()) / 86400), round(extract(epoch FROM g.expires_at - now()) / 86400)
  FROM public.discord_role_grants g WHERE g.guild_id = '982000000000000001' AND g.state <> 'done' ORDER BY 1
$$;
-- Starts over with one grant of the first reward.
CREATE FUNCTION pg_temp.has_grant(p_state text, p_days integer, p_ends interval DEFAULT NULL, p_give_before interval DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.discord_role_grants WHERE guild_id = '982000000000000001';
  INSERT INTO public.discord_role_grants
    (guild_id, discord_user_id, twitch_user_id, role_id, source, rule_id, source_key, state, already_had, grant_days, expires_at, give_before)
  VALUES ('982000000000000001', '9821', 'swtest-982', '1', 'reward', '5d820000-0000-4000-8000-0000000000b1', 'reward:old:rule', p_state,
    CASE WHEN p_state IN ('active', 'take') THEN false END, p_days, now() + p_ends, now() + p_give_before)
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

SELECT is(pg_temp.redeem('first'), 'opened', 'the first redemption opens a role');
SELECT results_eq('SELECT * FROM pg_temp.open_grants()', $$VALUES ('first', 'waiting', 7, 30::numeric, NULL::numeric)$$, 'it waits 30 days for the viewer, for 7 days');
SELECT results_eq($$SELECT guild_id, role_id, twitch_user_id, discord_user_id, source FROM public.discord_role_grants WHERE guild_id = '982000000000000001'$$,
  $$VALUES ('982000000000000001', '1', 'swtest-982', NULL::text, 'reward')$$, 'the role of the reward, in its server');
SELECT results_eq($$SELECT pg_temp.redeem(r) FROM unnest(ARRAY['first', 'second', 'second', 'first']) r$$,
  ARRAY['duplicate', 'extended', 'duplicate', 'duplicate'], 'each redemption counts once, however often it is sent');
SELECT results_eq('SELECT * FROM pg_temp.open_grants()', $$VALUES ('first', 'waiting', 14, 30::numeric, NULL::numeric)$$, 'so there are 14 days');
SELECT results_eq($$SELECT pg_temp.redeem('second', 2) UNION ALL SELECT pg_temp.redeem('third', 1, 'swtest-983')$$, ARRAY['opened', 'opened'],
  'another reward or another viewer is a role of its own');

SELECT pg_temp.has_grant('active', 7, '3 days') \gset ignored_
SELECT is(pg_temp.redeem('second'), 'extended', 'a role that is on');
SELECT results_eq('SELECT state, ends_in FROM pg_temp.open_grants()', $$VALUES ('active', 10::numeric)$$, 'gets the days added to its end');
SELECT pg_temp.has_grant('active', 7, '-1 day') \gset ignored_
SELECT pg_temp.redeem('second') \gset ignored_
SELECT results_eq('SELECT state, ends_in FROM pg_temp.open_grants()', $$VALUES ('active', 7::numeric)$$, 'or from now, when the end has passed');

SELECT pg_temp.has_grant('waiting', 360, NULL, '1 day') \gset ignored_
SELECT pg_temp.redeem('second') \gset ignored_
SELECT results_eq('SELECT days, give_within FROM pg_temp.open_grants()', $$VALUES (365, 30::numeric)$$, 'a year at most is saved up, with 30 new days to claim it');
SELECT pg_temp.has_grant('waiting', 7, NULL, '100 days') \gset ignored_
SELECT pg_temp.redeem('second') \gset ignored_
SELECT results_eq('SELECT days, give_within FROM pg_temp.open_grants()', $$VALUES (14, 100::numeric)$$, 'and somebody who left never gets less time than they had');

SELECT pg_temp.has_grant('active', NULL) \gset ignored_
SELECT is(pg_temp.redeem('second'), 'extended', 'a role without an end');
SELECT results_eq('SELECT days, ends_in FROM pg_temp.open_grants()', $$VALUES (NULL::integer, NULL::numeric)$$, 'keeps none');
SELECT pg_temp.has_grant('active', 7, '3 days') \gset ignored_
UPDATE public.discord_role_rules SET grant_days = NULL WHERE reward_id = 'r1';
SELECT pg_temp.redeem('second') \gset ignored_
SELECT results_eq('SELECT state, days, ends_in FROM pg_temp.open_grants()', $$VALUES ('active', NULL::integer, NULL::numeric)$$,
  'and one with an end loses it when the reward has none any more');
UPDATE public.discord_role_rules SET grant_days = 7 WHERE reward_id = 'r1';

SELECT pg_temp.has_grant('take', 7, '-1 day') \gset ignored_
SELECT is(pg_temp.redeem('second'), 'opened', 'a role that is coming off is over: a new one opens');
SELECT results_eq('SELECT key, state FROM pg_temp.open_grants()', $$VALUES ('old', 'take'), ('second', 'waiting')$$, 'next to it');

SELECT throws_ok($$SELECT pg_temp.redeem('fourth', 9)$$, 'P0002', NULL, 'a rule that is gone gives nothing');
SELECT throws_ok($$SELECT pg_temp.redeem('fourth', 3)$$, 'P0002', NULL, 'and neither does one that isn''t for a reward');
RESET ROLE;

-- The days can't be saved: the redemption isn't counted either.
SELECT pg_temp.has_grant('active', 7, '3 days') \gset ignored_
CREATE FUNCTION pg_temp.break_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$;
CREATE TRIGGER break_update BEFORE UPDATE ON public.discord_role_grants FOR EACH ROW EXECUTE FUNCTION pg_temp.break_update();
SELECT throws_ok($$SELECT pg_temp.redeem('second')$$, 'P0001', 'disk full', 'an error while the days are added');
DROP TRIGGER break_update ON public.discord_role_grants;
SELECT is(pg_temp.redeem('second'), 'extended', 'leaves nothing behind, so the same redemption counts the next time');

SELECT ok(NOT has_function_privilege('authenticated', 'public.redeem_discord_reward_role(uuid, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.redeem_discord_reward_role(uuid, text, text)', 'EXECUTE'), 'only our own servers can redeem');

SELECT * FROM finish();
ROLLBACK;
