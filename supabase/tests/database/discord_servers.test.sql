-- Whose Discord server it is, and when it may start things (20270227100300,
-- 20270227102100): link_discord_server(), restart_discord_posting() and
-- active_discord_servers().
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(50);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d200000-0000-4000-8000-0000000000a1', 'discord-servers-a@test.local', '{"provider":"email"}', '{}'),
  ('5d200000-0000-4000-8000-0000000000b1', 'discord-servers-b@test.local', '{"provider":"email"}', '{}');
SET LOCAL ROLE service_role;

-- A new server -----------------------------------------------------------------

SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000a1', 'Server', '9521', 'abc'),
  'linked', 'a new server is linked');
SELECT is(
  (SELECT to_jsonb(s) - ARRAY['added_at', 'created_at', 'updated_at'] FROM public.discord_servers s WHERE guild_id = '952000000000000001'),
  '{"guild_id": "952000000000000001", "user_id": "5d200000-0000-4000-8000-0000000000a1", "name": "Server", "icon_hash": "abc",
    "added_by_discord_user_id": "9521", "access_lost_at": null, "ended_at": null, "removed_at": null}'::jsonb, 'with who added it');
SELECT is_empty(
  $$SELECT key FROM public.discord_server_settings x, jsonb_each(to_jsonb(x))
    WHERE x.guild_id = '952000000000000001' AND key LIKE '%\_enabled' AND value <> 'false'$$, 'and every switch off');

RESET ROLE;
SELECT ok(EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1
      AND (l.classid::bigint << 32 | l.objid::bigint) = hashtextextended('discord_server:952000000000000001', 0)),
  'one link at a time per server');
SET LOCAL ROLE service_role;

-- Things that would post, last moved a while ago.
INSERT INTO public.discord_alert_targets (guild_id, broadcaster_id, broadcaster_login, broadcaster_name, channel_id, post_from)
  VALUES ('952000000000000001', '1', 'a', 'A', '1', now() - interval '30 days');
INSERT INTO public.discord_clip_rules (guild_id, channel_id, post_from) VALUES ('952000000000000001', '1', now() - interval '30 days');
INSERT INTO public.discord_built_messages (id, guild_id, name, draft)
  VALUES ('5d200000-0000-4000-8000-0000000000c1', '952000000000000001', 'Message', '{}');
INSERT INTO public.discord_message_schedules (guild_id, message_id, channel_id, every_minutes, timezone, next_run_at, claimed_at, attempts, first_tried_at) VALUES
  -- 20:00 in Amsterdam, once in winter and once in summer: one of the two is across a clock change from today.
  ('952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '11', 1440, 'Europe/Amsterdam', '2026-01-10 19:00+00', now(), 2, now()),
  ('952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '12', 10080, 'Europe/Amsterdam', '2026-07-10 18:00+00', NULL, 0, NULL),
  ('952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '13', 90, 'UTC', now() - interval '200 minutes', NULL, 0, NULL),
  ('952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '14', NULL, 'UTC', now() - interval '2 hours', NULL, 0, NULL),
  ('952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '15', NULL, 'UTC', now() + interval '2 hours', NULL, 0, NULL);

-- The same account adds it again ---------------------------------------------------

SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000a1', 'New name', '9522'),
  'linked', 'adding the bot again to a server that works is fine');
SELECT results_eq($$SELECT name, icon_hash, added_by_discord_user_id FROM public.discord_servers WHERE guild_id = '952000000000000001'$$,
  $$VALUES ('New name', NULL::text, '9522')$$, 'and refreshes its name and who added it');
SELECT is((SELECT count(*)::integer FROM public.discord_clip_rules WHERE guild_id = '952000000000000001' AND post_from < now()),
  1, 'without skipping clips');

UPDATE public.discord_servers SET removed_at = now(), ended_at = now(), access_lost_at = now() WHERE guild_id = '952000000000000001';
UPDATE public.discord_server_settings SET alerts_enabled = true WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000a1', 'New name', '9522'),
  'linked', 'a server that was gone comes back');
SELECT is((SELECT num_nonnulls(removed_at, ended_at, access_lost_at) FROM public.discord_servers WHERE guild_id = '952000000000000001'),
  0, 'and is active again');
SELECT ok((SELECT alerts_enabled FROM public.discord_server_settings WHERE guild_id = '952000000000000001'), 'with the settings it had');
SELECT results_eq(
  $$SELECT post_from FROM public.discord_alert_targets WHERE guild_id = '952000000000000001'
    UNION ALL SELECT post_from FROM public.discord_clip_rules WHERE guild_id = '952000000000000001'$$,
  'VALUES (now()), (now())', 'what happened while it was gone is not posted afterwards');

SELECT ok(
  next_run_at > now() AND next_run_at <= now() + interval '25 hours' AND (next_run_at AT TIME ZONE 'Europe/Amsterdam')::time = '20:00',
  'a daily message goes to its next moment, at the same local time')
FROM public.discord_message_schedules WHERE channel_id = '11';
SELECT ok(
  next_run_at > now() AND next_run_at <= now() + interval '7 days 1 hour' AND (next_run_at AT TIME ZONE 'Europe/Amsterdam')::time = '20:00'
    AND extract(isodow FROM next_run_at AT TIME ZONE 'Europe/Amsterdam') = 5,
  'a weekly one also stays on its day')
FROM public.discord_message_schedules WHERE channel_id = '12';
SELECT is(next_run_at, now() + interval '70 minutes', 'one every 90 minutes keeps its rhythm')
FROM public.discord_message_schedules WHERE channel_id = '13';
SELECT results_eq($$SELECT channel_id, enabled FROM public.discord_message_schedules WHERE channel_id IN ('14', '15') ORDER BY 1$$,
  $$VALUES ('14', false), ('15', true)$$, 'one that had to go out once in that time is off, one that is still to come stays on');
SELECT is((SELECT count(*)::integer FROM public.discord_message_schedules
    WHERE guild_id = '952000000000000001' AND (claimed_at IS NOT NULL OR attempts > 0 OR first_tried_at IS NOT NULL)),
  0, 'and no run is half done');

-- 02:30 every day, in a zone whose clocks go from 02:00 to 03:00 on the first day that has 02:30 still to come.
DELETE FROM public.discord_message_schedules WHERE guild_id = '952000000000000001';
SELECT (now() AT TIME ZONE 'UTC' + interval '21 hours 30 minutes')::date AS skipped_day \gset
INSERT INTO public.discord_message_schedules (guild_id, message_id, channel_id, every_minutes, timezone, next_run_at)
  SELECT '952000000000000001', '5d200000-0000-4000-8000-0000000000c1', '16', 1440,
    format('AAA0BBB,%s/2,%s/2', d - 1, (d + 99) % 365), (:'skipped_day'::date - 3 + time '02:30') AT TIME ZONE 'UTC'
  FROM (SELECT extract(doy FROM :'skipped_day'::date)::integer) s(d);
SELECT public.restart_discord_posting('952000000000000001');
SELECT is(next_run_at AT TIME ZONE timezone, :'skipped_day'::date + 1 + time '02:30',
  'a time the clocks skip has no moment that day, and is the same the day after')
FROM public.discord_message_schedules WHERE channel_id = '16';

-- Another account adds it ----------------------------------------------------------

SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523'),
  'own_other_account', 'refused while the bot works there for the first');
UPDATE public.discord_servers SET ended_at = now() WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523'),
  'own_other_account', 'also when only the plan of the first ended');
UPDATE public.discord_servers SET access_lost_at = now() WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523'),
  'needs_cleanup', 'the first can no longer manage it: clean up first');
UPDATE public.discord_servers SET access_lost_at = NULL, removed_at = now() WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523'),
  'needs_cleanup', 'and the same when the bot had left');
SELECT is((SELECT user_id || ' ' || name FROM public.discord_servers WHERE guild_id = '952000000000000001'),
  '5d200000-0000-4000-8000-0000000000a1 New name', 'none of these answers changed anything');

-- The caller deleted the ticket files. Roles the last owner's bot gave: 1 to 3 are ours, 4 the member had already.
INSERT INTO public.discord_role_rules (id, guild_id, kind, role_id)
  VALUES ('5d200000-0000-4000-8000-0000000000d1', '952000000000000001', 'follower', '1');
CREATE FUNCTION pg_temp.give_roles() RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.discord_role_grants
    (guild_id, discord_user_id, twitch_user_id, role_id, rule_id, source, source_key, state, already_had, expires_at) VALUES
    ('952000000000000001', '95291', 'swtest-91', '1', '5d200000-0000-4000-8000-0000000000d1', 'twitch', 'server-test:1', 'active', false, NULL),
    ('952000000000000001', '95291', 'swtest-91', '1', NULL, 'reward', 'server-test:1, again', 'give', false, now() + interval '1 day'),
    ('952000000000000001', '95292', NULL, '2', NULL, 'workflow', 'server-test:2', 'take', false, NULL),
    ('952000000000000001', '95293', NULL, '3', NULL, 'live', 'server-test:3', 'active', false, NULL),
    ('952000000000000001', '95294', NULL, '4', NULL, 'live', 'server-test:4', 'active', true, NULL),
    ('952000000000000001', '95295', NULL, '5', NULL, 'live', 'server-test:5', 'give', NULL, NULL),
    ('952000000000000001', '95296', NULL, '6', NULL, 'live', 'server-test:6', 'done', false, NULL)
$$;
SELECT pg_temp.give_roles();
-- This one is being put on right now.
UPDATE public.discord_role_grants SET claimed_at = now() WHERE source_key = 'server-test:1, again';
UPDATE public.discord_servers SET access_lost_at = now(), removed_at = NULL WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523', p_files_deleted => true),
  'linked', 'after that it is theirs');
SELECT ok(NOT (SELECT alerts_enabled FROM public.discord_server_settings WHERE guild_id = '952000000000000001')
  AND NOT EXISTS (SELECT 1 FROM public.discord_alert_targets WHERE guild_id = '952000000000000001'), 'and starts empty');
SELECT is((SELECT user_id || ' ' || name FROM public.discord_servers WHERE guild_id = '952000000000000001'),
  '5d200000-0000-4000-8000-0000000000b1 Mine now', 'with its own name and owner');
SELECT results_eq(
  $$SELECT discord_user_id, role_id, state, twitch_user_id, rule_id::text, expires_at::text FROM public.discord_role_grants
    WHERE guild_id = '952000000000000001' ORDER BY 1$$,
  $$VALUES ('95291', '1', 'take', NULL::text, NULL::text, NULL::text), ('95292', '2', 'take', NULL, NULL, NULL), ('95293', '3', 'take', NULL, NULL, NULL)$$,
  'and the roles the bot gave for the last owner come off');
SELECT results_eq($$SELECT discord_user_id FROM public.claim_discord_role_grants() WHERE guild_id = '952000000000000001' ORDER BY 1$$,
  ARRAY['95292', '95293'], 'by the worker, but not one that is still being put on');
UPDATE public.discord_role_grants SET claimed_at = claimed_at - interval '6 minutes' WHERE guild_id = '952000000000000001' AND discord_user_id = '95291';
SELECT results_eq($$SELECT discord_user_id FROM public.claim_discord_role_grants() WHERE guild_id = '952000000000000001'$$,
  ARRAY['95291'], 'that one comes off after it');
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000a1', 'Back', '9521', p_files_deleted => true),
  'own_other_account', 'deleted files alone take nothing from an owner who has the bot in');

DELETE FROM public.discord_role_grants WHERE guild_id = '952000000000000001';
INSERT INTO public.discord_role_rules (id, guild_id, kind, role_id)
  VALUES ('5d200000-0000-4000-8000-0000000000d1', '952000000000000001', 'follower', '1');
SELECT pg_temp.give_roles();
UPDATE public.discord_servers SET access_lost_at = now(), removed_at = now() WHERE guild_id = '952000000000000001';
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000a1', 'Mine now', '9523', p_files_deleted => true),
  'linked', 'the same for a server the bot had left');
SELECT is_empty($$SELECT 1 FROM public.discord_role_grants WHERE guild_id = '952000000000000001'$$,
  'where roles the bot left behind stay with the members');
SELECT is(public.delete_discord_server_data('952000000000000001'), true, 'its data can be deleted');
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Mine now', '9523'),
  'linked', 'and then anybody can add it');

-- Blocked, and one too many ----------------------------------------------------------

INSERT INTO public.discord_blocked_servers (guild_id, reason) VALUES ('952000000000000001', 'Test'), ('952000000000000009', 'Test');
SELECT is(public.link_discord_server('952000000000000009', '5d200000-0000-4000-8000-0000000000b1', 'Blocked', '9523'),
  'blocked', 'a blocked server is refused');
SELECT is(public.link_discord_server('952000000000000001', '5d200000-0000-4000-8000-0000000000b1', 'Blocked', '9523'),
  'blocked', 'also for the account that has it');
DELETE FROM public.discord_blocked_servers WHERE guild_id = '952000000000000001';

SELECT is(public.link_discord_server('95200000000000001' || n, '5d200000-0000-4000-8000-0000000000b1', 'Server', '9523'),
  'linked', 'server ' || n) FROM generate_series(1, 2) n;
SELECT throws_ok($$SELECT public.link_discord_server('952000000000000013', '5d200000-0000-4000-8000-0000000000b1', 'Server', '9523')$$,
  '23514', 'discord limit reached: max_servers', 'a fourth server is over the limit');

-- Which servers may start things ------------------------------------------------------
-- 011 and 012 of user b, and one change at a time.

RESET ROLE;
CREATE FUNCTION pg_temp.active(p_feature text DEFAULT NULL) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(right(guild_id, 3) ORDER BY guild_id), '{}') FROM public.active_discord_servers(p_feature)
  WHERE guild_id LIKE '95200000000000001_'
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

SELECT is(pg_temp.active(), '{}', 'without the invite no server is active');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('5d200000-0000-4000-8000-0000000000b1', 'discord_bot_invite', 'active');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.active(), '{011,012}', 'with it they are');
SELECT is(pg_temp.active('alerts'), '{}', 'a feature that is off everywhere has none');
UPDATE public.discord_server_settings SET alerts_enabled = true WHERE guild_id = '952000000000000012';
INSERT INTO public.discord_ticket_settings (guild_id, enabled) VALUES ('952000000000000011', true);
SELECT is(pg_temp.active('alerts'), '{012}', 'a feature gives the servers that have it on');
SELECT is(pg_temp.active('tickets'), '{011}', 'tickets have their switch in their own table');
SELECT throws_ok($$SELECT public.active_discord_servers('alert')$$, '22023', NULL, 'a feature that does not exist is an error, not an empty list');

UPDATE public.discord_servers SET removed_at = now() WHERE guild_id = '952000000000000011';
SELECT is(pg_temp.active(), '{012}', 'not where the bot is gone');
UPDATE public.discord_servers SET removed_at = NULL, access_lost_at = now() WHERE guild_id = '952000000000000011';
SELECT is(pg_temp.active(), '{012}', 'not where the person who added it lost their rights');
UPDATE public.discord_servers SET access_lost_at = NULL WHERE guild_id = '952000000000000011';
INSERT INTO public.discord_blocked_servers (guild_id, reason) VALUES ('952000000000000011', 'Test');
SELECT is(pg_temp.active(), '{012}', 'not where staff blocked it');
DELETE FROM public.discord_blocked_servers WHERE guild_id = '952000000000000011';

RESET ROLE;
UPDATE auth.users SET banned_until = now() + interval '1 year' WHERE id = '5d200000-0000-4000-8000-0000000000b1';
SELECT is(pg_temp.active(), '{}', 'not for a banned account');
UPDATE auth.users SET banned_until = now() - interval '1 day' WHERE id = '5d200000-0000-4000-8000-0000000000b1';
SELECT is(pg_temp.active(), '{011,012}', 'a ban that is over is no ban');
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 minute' WHERE user_id = '5d200000-0000-4000-8000-0000000000b1';
SELECT is(pg_temp.active(), '{}', 'and not after the invite ended');

SELECT * FROM finish();
ROLLBACK;
