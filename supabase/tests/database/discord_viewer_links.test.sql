-- A viewer's Twitch and Discord account, linked and unlinked (20270228102400),
-- and what that does to the roles they have. A role we gave is taken back, a
-- role they had before us never is.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(33);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d300000-0000-4000-8000-0000000000a1', 'discord-viewers@test.local', '{"provider":"email"}', '{}');
SELECT count(public.link_discord_server('95300000000000000' || n, '5d300000-0000-4000-8000-0000000000a1', 'Server', '9599'))
FROM generate_series(1, 2) n \gset ignored_

-- name: what the test calls the grant. The other columns as in the table.
CREATE FUNCTION pg_temp.grant_role(
  p_name text, p_discord text, p_twitch text, p_state text, p_source text DEFAULT 'reward',
  p_already_had boolean DEFAULT NULL, p_attempts integer DEFAULT 0, p_rule uuid DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.discord_role_grants
    (guild_id, discord_user_id, twitch_user_id, role_id, source, source_key, state, already_had, attempts, rule_id, give_before)
  VALUES ('953000000000000001', p_discord, p_twitch, '1', p_source, 'viewer-test:' || p_name, p_state, p_already_had, p_attempts, p_rule,
    now() + interval '30 days')
$$;
CREATE FUNCTION pg_temp.grants() RETURNS TABLE (name text, state text, twitch_user_id text) LANGUAGE sql AS $$
  SELECT substr(source_key, 13), state, twitch_user_id FROM public.discord_role_grants
  WHERE source_key LIKE 'viewer-test:%' ORDER BY source_key
$$;
CREATE FUNCTION pg_temp.links() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT discord_user_id || ' ' || twitch_user_id FROM public.discord_viewer_links WHERE twitch_user_id LIKE 'swtest-%' ORDER BY 1
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- Linking -----------------------------------------------------------------------

SELECT pg_temp.grant_role('waits for a link', NULL, 'swtest-1', 'waiting');
SELECT ok(public.link_discord_viewer('9531', 'swtest-1', 'one', 'One'), 'a new link');
SELECT results_eq('SELECT * FROM pg_temp.links()', $$VALUES ('9531 swtest-1')$$, 'is kept');
SELECT results_eq('SELECT * FROM pg_temp.grants()', $$VALUES ('waits for a link', 'waiting', 'swtest-1')$$,
  'a role that waited for it still waits, for the member check');
SELECT ok(NOT public.link_discord_viewer('9531', 'swtest-1', 'one_new', 'One new'), 'the same pair again is not a new link');
SELECT is((SELECT twitch_login || ' ' || twitch_display_name FROM public.discord_viewer_links WHERE discord_user_id = '9531'),
  'one_new One new', 'but refreshes the names');
SELECT is((SELECT count(*)::integer FROM pg_temp.grants()), 1, 'and leaves the roles alone');

RESET ROLE;
SELECT is((SELECT count(*)::integer FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1
      AND (l.classid::bigint << 32 | l.objid::bigint) IN
        (hashtextextended('discord_viewer:discord:9531', 0), hashtextextended('discord_viewer:twitch:swtest-1', 0))),
  2, 'one link at a time for each of the two accounts');
SET LOCAL ROLE service_role;

-- Who of a member list is linked -------------------------------------------------------

SELECT is(public.linked_discord_users(ARRAY['9530', '9531', '9539']), ARRAY['9531'], 'only who is linked is found in a list');
SELECT is(public.linked_discord_users(ARRAY['9530']), '{}'::text[], 'nobody linked is an empty list, not nothing');
SELECT ok(NOT has_function_privilege('authenticated', 'public.linked_discord_users(text[])', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.linked_discord_users(text[])', 'EXECUTE'), 'the website''s visitors can''t ask it');

-- Another Twitch account for the same Discord account --------------------------------

INSERT INTO public.discord_server_viewers (guild_id, discord_user_id, next_check_at)
  SELECT '95300000000000000' || n, '9531', now() + interval '1 day' FROM generate_series(1, 2) n;
SELECT pg_temp.grant_role('on', '9531', 'swtest-1', 'active', 'twitch', false);
SELECT ok(public.link_discord_viewer('9531', 'swtest-2', 'two', 'Two'), 'the newest proof wins');
SELECT results_eq('SELECT * FROM pg_temp.links()', $$VALUES ('9531 swtest-2')$$, 'and replaces the older link');
SELECT results_eq('SELECT * FROM pg_temp.grants()', $$VALUES ('on', 'take', NULL::text)$$,
  'what the old Twitch account brought ends');
SELECT is((SELECT count(*)::integer FROM public.discord_server_viewers WHERE discord_user_id = '9531' AND next_check_at <= now()),
  2, 'they are still in their servers, and are checked right away');

-- Another Discord account for the same Twitch account --------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'viewer-test:%';
SELECT pg_temp.grant_role('on', '9531', 'swtest-2', 'active', 'workflow', false);
SELECT ok(public.link_discord_viewer('9532', 'swtest-2', 'two', 'Two'), 'the Twitch account moves to another Discord account');
SELECT results_eq('SELECT * FROM pg_temp.links()', $$VALUES ('9532 swtest-2')$$, 'the first Discord account has no link left');
SELECT results_eq('SELECT * FROM pg_temp.grants()', $$VALUES ('on', 'take', NULL::text)$$, 'and loses its roles');
SELECT is((SELECT count(*)::integer FROM public.discord_server_viewers WHERE discord_user_id IN ('9531', '9532')), 0,
  'the bot has to say which servers the second one is in');

-- Both accounts were linked to somebody else.
SELECT public.link_discord_viewer('9533', 'swtest-3', 'three', 'Three') \gset ignored_
SELECT ok(public.link_discord_viewer('9533', 'swtest-2', 'two', 'Two'), 'two older links end at once');
SELECT results_eq('SELECT * FROM pg_temp.links()', $$VALUES ('9533 swtest-2')$$, 'and one is left');

-- Unlinking, with a grant in every state ------------------------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'viewer-test:%';
SELECT pg_temp.grant_role('a waiting', NULL, 'swtest-2', 'waiting');
SELECT pg_temp.grant_role('b not started', '9533', 'swtest-2', 'give');
SELECT pg_temp.grant_role('c claimed, member not read', '9533', 'swtest-2', 'give', 'reward', NULL, 1);
SELECT pg_temp.grant_role('d being given', '9533', 'swtest-2', 'give', 'reward', false, 1);
SELECT pg_temp.grant_role('e on', '9533', 'swtest-2', 'active', 'twitch', false);
SELECT pg_temp.grant_role('f had it before us', '9533', 'swtest-2', 'active', 'reward', true);
SELECT pg_temp.grant_role('g live role', '9533', NULL, 'active', 'live', false);
SELECT pg_temp.grant_role('h done', '9533', 'swtest-2', 'done', 'reward', false);
SELECT pg_temp.grant_role('i somebody else', '9539', 'swtest-9', 'active', 'reward', false);
SELECT pg_temp.grant_role('j asked for again before it was off', '9533', 'swtest-2', 'give', 'twitch', false);
UPDATE public.discord_role_grants SET claimed_at = now() WHERE source_key = 'viewer-test:d being given';

SELECT ok(public.unlink_discord_viewer(p_twitch_user_id => 'swtest-2'), 'unlinked by the Twitch account');
SELECT results_eq('SELECT * FROM pg_temp.links()', ARRAY[]::text[], 'the link is gone');
SELECT results_eq('SELECT * FROM pg_temp.grants()', $$VALUES
  ('c claimed, member not read', 'done', NULL::text),
  ('d being given', 'take', NULL),
  ('e on', 'take', NULL),
  ('f had it before us', 'done', NULL),
  ('g live role', 'active', NULL),
  ('h done', 'done', NULL),
  ('i somebody else', 'active', 'swtest-9'),
  ('j asked for again before it was off', 'take', NULL)$$,
  'only what we gave is taken back, and the pair is in no row any more');
SELECT ok((SELECT claimed_at IS NOT NULL AND attempts = 0 AND next_attempt_at <= now()
    FROM public.discord_role_grants WHERE source_key = 'viewer-test:d being given'),
  'the worker that is giving a role finishes first');
SELECT is((SELECT changed_at FROM public.discord_role_grants WHERE source_key = 'viewer-test:e on'), now(), 'the change is dated');
SELECT ok(NOT public.unlink_discord_viewer(p_discord_user_id => '9533'), 'unlinking twice says there was no link');
SELECT throws_ok($$SELECT public.unlink_discord_viewer()$$, '22023', NULL, 'it needs an account');
SELECT throws_ok($$SELECT public.unlink_discord_viewer('9533', 'swtest-2')$$, '22023', NULL, 'and only one');
SELECT throws_ok($$SELECT public.end_discord_role_grants(p_role_id => '1')$$, '22023', NULL,
  'grants never end for every server at once');

-- A rule that goes, or gives another role ------------------------------------------------

DELETE FROM public.discord_role_grants WHERE source_key LIKE 'viewer-test:%';
INSERT INTO public.discord_role_rules (id, guild_id, kind, reward_id, role_id) VALUES
  ('5d300000-0000-4000-8000-0000000000b1', '953000000000000001', 'reward', 'r1', '1'),
  ('5d300000-0000-4000-8000-0000000000b2', '953000000000000001', 'reward', 'r2', '1');
SELECT pg_temp.grant_role('rule 1', '9531', 'swtest-1', 'active', 'reward', false, 1, '5d300000-0000-4000-8000-0000000000b1');
SELECT pg_temp.grant_role('rule 2', '9531', 'swtest-1', 'active', 'reward', false, 1, '5d300000-0000-4000-8000-0000000000b2');
UPDATE public.discord_role_rules SET grant_days = 7, role_id = '1' WHERE kind = 'reward';
SELECT results_eq('SELECT name, state FROM pg_temp.grants()', $$VALUES ('rule 1', 'active'), ('rule 2', 'active')$$,
  'another number of days takes nothing back');
UPDATE public.discord_role_rules SET role_id = '2' WHERE reward_id = 'r1';
SELECT results_eq('SELECT name, state FROM pg_temp.grants()', $$VALUES ('rule 1', 'take'), ('rule 2', 'active')$$,
  'another role takes the old one back');
DELETE FROM public.discord_role_rules WHERE reward_id = 'r2';
SELECT results_eq('SELECT name, state FROM pg_temp.grants()', $$VALUES ('rule 1', 'take'), ('rule 2', 'take')$$,
  'and so does deleting the rule');

SELECT throws_ok($$INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, source_key, state, already_had)
  VALUES ('953000000000000001', '9531', '1', 'live', 'viewer-test:x', 'take', true)$$, '23514', NULL,
  'a role the member had before us can never be queued to be taken');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
