-- Which roles have to be given and taken back, and which viewers have to be
-- looked at on Twitch (20270228102700): claim_discord_role_grants() and
-- claim_discord_server_viewers().
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(28);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d500000-0000-4000-8000-0000000000a1', 'discord-roles-a@test.local', '{"provider":"email"}', '{}'),
  ('5d500000-0000-4000-8000-0000000000b1', 'discord-roles-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('5d500000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active');
-- 1 and 2 may start things, 3 only gives roles for rewards, 4 has no invite, 5 has no bot.
SELECT count(public.link_discord_server('95500000000000000' || n, u::uuid, 'Server', '9599'))
FROM (VALUES (1, '5d500000-0000-4000-8000-0000000000a1'), (2, '5d500000-0000-4000-8000-0000000000a1'),
  (3, '5d500000-0000-4000-8000-0000000000a1'), (4, '5d500000-0000-4000-8000-0000000000b1'),
  (5, '5d500000-0000-4000-8000-0000000000b1')) s(n, u) \gset ignored_
UPDATE public.discord_servers SET removed_at = now() WHERE guild_id = '955000000000000005';

-- Viewers 1 to 5 are linked and in servers 1 to 4. Viewer 6 is linked, but in no server.
SELECT count(public.link_discord_viewer('955' || n, 'swtest-' || n, 'viewer' || n, 'Viewer ' || n)) FROM generate_series(1, 6) n \gset ignored_
INSERT INTO public.discord_server_viewers (guild_id, discord_user_id, next_check_at)
  SELECT '95500000000000000' || g, '955' || n, now() + interval '1 hour' FROM generate_series(1, 4) g, generate_series(1, 5) n;

-- p_name is the name of the case. Each case has a role of its own, unless it says otherwise.
CREATE SEQUENCE pg_temp.roles;
CREATE FUNCTION pg_temp.grant_role(
  p_name text, p_state text, p_guild integer DEFAULT 1, p_discord text DEFAULT '9551', p_twitch text DEFAULT 'swtest-1',
  p_role text DEFAULT NULL, p_source text DEFAULT 'reward', p_already_had boolean DEFAULT NULL,
  p_expires interval DEFAULT NULL, p_give_before interval DEFAULT '30 days', p_rule uuid DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.discord_role_grants
    (guild_id, discord_user_id, twitch_user_id, role_id, source, source_key, state, already_had, attempts, expires_at, give_before, rule_id)
  VALUES ('95500000000000000' || p_guild, p_discord, p_twitch, coalesce(p_role, nextval('pg_temp.roles')::text), p_source,
    'role-test:' || p_name, p_state, p_already_had, CASE WHEN p_state IN ('active', 'take') THEN 1 ELSE 0 END,
    now() + p_expires, now() + p_give_before, p_rule)
$$;
CREATE FUNCTION pg_temp.claimed(p_limit integer DEFAULT 50, p_per_server integer DEFAULT 25) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT substr(source_key, 11) || ': ' || state FROM public.claim_discord_role_grants(p_limit, p_per_server) ORDER BY source_key
$$;
CREATE FUNCTION pg_temp.state_of(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT state FROM public.discord_role_grants WHERE source_key = 'role-test:' || p_name), 'deleted')
$$;
GRANT USAGE ON SEQUENCE pg_temp.roles TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- Roles that wait for their person -----------------------------------------------------

SELECT pg_temp.grant_role('a linked member', 'waiting', p_discord => NULL);
SELECT pg_temp.grant_role('b not linked', 'waiting', p_discord => NULL, p_twitch => 'swtest-9');
SELECT pg_temp.grant_role('c linked, not in the server', 'waiting', p_discord => NULL, p_twitch => 'swtest-6');
SELECT pg_temp.grant_role('d nobody can get it any more', 'waiting', p_give_before => '-1 minute');
SELECT pg_temp.grant_role('e still possible', 'waiting', p_give_before => '1 day');
SELECT pg_temp.grant_role('f no invite', 'waiting', 4);
SELECT pg_temp.grant_role('g time is up', 'waiting', p_expires => '-1 minute');
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a linked member: give'), ('e still possible: give')$$,
  'a waiting role is given once its person is linked and in the server');
SELECT is((SELECT discord_user_id FROM public.discord_role_grants WHERE source_key = 'role-test:a linked member'), '9551',
  'to the Discord account of that Twitch account');
SELECT results_eq(
  $$SELECT pg_temp.state_of(name) FROM unnest(ARRAY['b not linked', 'c linked, not in the server', 'd nobody can get it any more', 'f no invite', 'g time is up']) name$$,
  ARRAY['waiting', 'waiting', 'waiting', 'waiting', 'deleted'], 'the others wait, and one whose time is up goes');
SELECT is_empty('SELECT pg_temp.claimed()', 'nothing is handed out twice');

UPDATE public.discord_role_grants SET claimed_at = now() - interval '5 minutes' WHERE source_key = 'role-test:a linked member';
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a linked member: give')$$, 'a claim nobody finished comes back');
SELECT is((SELECT attempts FROM public.discord_role_grants WHERE source_key = 'role-test:a linked member'), 2, 'and counts the tries');

-- Roles that have to come off ------------------------------------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('a time is up', 'active', p_already_had => false, p_expires => '0');
SELECT pg_temp.grant_role('b had it before us, time is up', 'active', p_already_had => true, p_expires => '0');
SELECT pg_temp.grant_role('c not yet', 'active', p_already_had => false, p_expires => '1 minute');
SELECT pg_temp.grant_role('d for good', 'active', p_already_had => false);
SELECT pg_temp.grant_role('e no invite', 'take', 4, p_already_had => false);
SELECT pg_temp.grant_role('f no bot', 'take', 5, p_already_had => false);
SELECT pg_temp.grant_role('g left before it was given', 'give', 1, '9556', 'swtest-6', p_source => 'twitch');
SELECT pg_temp.grant_role('h give, no invite', 'give', 4);
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a time is up: take'), ('e no invite: take')$$,
  'a role is taken back also where nothing new may start');
SELECT results_eq(
  $$SELECT pg_temp.state_of(name) FROM unnest(ARRAY['b had it before us, time is up', 'c not yet', 'd for good', 'f no bot', 'g left before it was given', 'h give, no invite']) name$$,
  ARRAY['done', 'active', 'active', 'take', 'deleted', 'give'], 'and nothing else changes that should not');
SELECT ok(prosrc ~ 'g\.expires_at <= now\(\)\s+FOR UPDATE SKIP LOCKED', 'a grant that gets more days at this moment is left for the next round')
FROM pg_proc WHERE oid = 'public.claim_discord_role_grants(integer, integer)'::regprocedure;

-- Roles for Twitch that nothing asks for any more --------------------------------------------
-- Servers 1 and 3 have a rule for followers. The switch of 3 is off.

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
INSERT INTO public.discord_role_rules (id, guild_id, kind, role_id) VALUES
  ('5d500000-0000-4000-8000-0000000000c1', '955000000000000001', 'follower', '70'),
  ('5d500000-0000-4000-8000-0000000000c3', '955000000000000003', 'follower', '70');
UPDATE public.discord_server_settings SET twitch_roles_enabled = true WHERE guild_id = '955000000000000001';
SELECT pg_temp.grant_role('a the rule asks for it', 'give', p_role => '70', p_source => 'twitch', p_rule => '5d500000-0000-4000-8000-0000000000c1');
SELECT pg_temp.grant_role('b the rule gives another role now', 'give', p_role => '71', p_source => 'twitch', p_rule => '5d500000-0000-4000-8000-0000000000c1');
SELECT pg_temp.grant_role('c the rule is gone', 'give', p_role => '72', p_source => 'twitch');
SELECT pg_temp.grant_role('d the switch is off', 'give', 3, p_role => '70', p_source => 'twitch', p_rule => '5d500000-0000-4000-8000-0000000000c3');
SELECT pg_temp.grant_role('e the rule is gone, the role is on', 'give', p_role => '73', p_source => 'twitch', p_already_had => false);
SELECT pg_temp.grant_role('f a reward, the rule is gone', 'give', p_role => '74');
SELECT results_eq('SELECT pg_temp.claimed()',
  $$VALUES ('a the rule asks for it: give'), ('e the rule is gone, the role is on: take'), ('f a reward, the rule is gone: give')$$,
  'a role for Twitch is only given while its rule asks for it');
SELECT results_eq(
  $$SELECT pg_temp.state_of(name) FROM unnest(ARRAY['b the rule gives another role now', 'c the rule is gone', 'd the switch is off']) name$$,
  ARRAY['deleted', 'deleted', 'deleted'], 'and does not wait for a rule that comes back');
DELETE FROM public.discord_role_rules WHERE guild_id LIKE '95500000000000000_';
UPDATE public.discord_server_settings SET twitch_roles_enabled = false WHERE guild_id = '955000000000000001';

-- Two reasons for the same role -----------------------------------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('a one reason ends', 'take', p_role => '77', p_already_had => false);
SELECT pg_temp.grant_role('b the other goes on', 'active', p_role => '77', p_already_had => false);
SELECT pg_temp.grant_role('c somebody else', 'take', p_discord => '9552', p_twitch => 'swtest-2', p_role => '77', p_already_had => false);
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('c somebody else: take')$$, 'a role stays on while another reason wants it');
SELECT is(pg_temp.state_of('a one reason ends'), 'done', 'and the first reason is finished');

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('a one reason ends', 'take', p_role => '78', p_already_had => false);
SELECT pg_temp.grant_role('b the other starts', 'give', p_role => '78');
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('b the other starts: give')$$, 'giving goes before taking the same role');
SELECT is(pg_temp.state_of('a one reason ends'), 'take', 'taking waits for how that ends');
UPDATE public.discord_role_grants SET state = 'done' WHERE source_key = 'role-test:b the other starts';
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a one reason ends: take')$$, 'and is not forgotten');

-- The first reason found the role there. Somebody took it off, and we gave it for the second.
DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('a had it by hand', 'active', p_role => '79', p_already_had => true);
SELECT pg_temp.grant_role('b ours, ends first', 'take', p_role => '79', p_already_had => false);
SELECT pg_temp.grant_role('c had another one by hand', 'active', p_role => '80', p_already_had => true);
SELECT is_empty('SELECT pg_temp.claimed()', 'the role stays on for the first reason');
SELECT results_eq($$SELECT substr(source_key, 11), already_had FROM public.discord_role_grants WHERE state = 'active' ORDER BY 1$$,
  $$VALUES ('a had it by hand', false), ('c had another one by hand', true)$$, 'and is ours from now on');
SELECT public.end_discord_role_grants(p_guild_id => '955000000000000001') \gset ignored_
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a had it by hand: take')$$, 'so it comes off with the last reason');

-- Two processes: the first is taking the role off when somebody is to get it again.
DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('a comes off', 'take', p_role => '81', p_already_had => false);
SELECT count(*) FROM pg_temp.claimed() \gset ignored_
SELECT pg_temp.grant_role('b given again', 'give', p_role => '81');
SELECT pg_temp.grant_role('c another role', 'give', p_role => '82');
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('c another role: give')$$, 'a role that is coming off is not given at the same moment');
UPDATE public.discord_role_grants SET state = 'done', claimed_at = NULL WHERE source_key = 'role-test:a comes off';
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('b given again: give')$$, 'but right after it');
UPDATE public.discord_role_grants SET state = 'take', already_had = false, claimed_at = now() - interval '6 minutes'
  WHERE source_key IN ('role-test:a comes off', 'role-test:b given again');
SELECT results_eq('SELECT pg_temp.claimed()', $$VALUES ('a comes off: take'), ('b given again: take')$$, 'a process that stopped holds nothing up');
SELECT ok(EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
      AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('claim_discord_role_grants:queue', 0)),
  'one process asks at a time, so the next one sees what this one took');

-- One large server doesn't hold up the others -----------------------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'role-test:%';
SELECT pg_temp.grant_role('server 1, ' || n, 'give') FROM generate_series(1, 5) n;
SELECT pg_temp.grant_role('server 2', 'give', 2);
SELECT results_eq($$SELECT split_part(c, ',', 1), count(*)::integer FROM pg_temp.claimed(50, 2) c GROUP BY 1 ORDER BY 1$$,
  $$VALUES ('server 1', 2), ('server 2: give', 1)$$, 'at most so many roles of one server at a time');
SELECT is((SELECT count(*)::integer FROM pg_temp.claimed(1, 25)), 1, 'and at most so many in all');

-- Viewers to look at on Twitch ---------------------------------------------------------------

UPDATE public.discord_server_settings SET twitch_roles_enabled = true WHERE guild_id LIKE '95500000000000000_';
INSERT INTO public.discord_role_rules (guild_id, kind, role_id)
  SELECT '95500000000000000' || n, 'follower', '1' FROM (VALUES (1), (2), (4)) s(n);
INSERT INTO public.discord_role_rules (guild_id, kind, reward_id, role_id) VALUES ('955000000000000003', 'reward', 'r', '1');
UPDATE public.discord_server_viewers SET next_check_at = now() WHERE guild_id <> '955000000000000002' OR discord_user_id = '9551';

SELECT results_eq('SELECT guild_id, count(*)::integer FROM public.claim_discord_server_viewers(100, 3) GROUP BY 1 ORDER BY 1',
  $$VALUES ('955000000000000001', 3), ('955000000000000002', 1)$$,
  'only where a rule needs Twitch and the server may start things, and so many of one server at a time');
SELECT results_eq('SELECT * FROM public.claim_discord_server_viewers(1) ORDER BY 2',
  $$VALUES ('955000000000000001', '9554', 'swtest-4', 'viewer4')$$, 'with the Twitch account to look at');
UPDATE public.discord_server_viewers SET claimed_at = now() - interval '5 minutes' WHERE guild_id = '955000000000000002' AND discord_user_id = '9551';
UPDATE public.discord_server_viewers SET next_check_at = now() + interval '15 minutes', claimed_at = NULL WHERE guild_id = '955000000000000001';
SELECT results_eq('SELECT guild_id, discord_user_id FROM public.claim_discord_server_viewers()',
  $$VALUES ('955000000000000002', '9551')$$, 'one that was looked at waits, one that was claimed and never finished comes back');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
