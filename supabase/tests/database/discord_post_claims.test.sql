-- Who sends a post in a streamer's server (20270227102700): the claims of
-- alerts, clips, recaps and timed messages. Two processes never get the same
-- row, a claim that is never finished comes back, and a server that ended
-- starts nothing new. Which streams are in a recap: discord_recap_parts.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d400000-0000-4000-8000-0000000000a1', 'discord-claims-a@test.local', '{"provider":"email"}', '{}'),
  ('5d400000-0000-4000-8000-0000000000b1', 'discord-claims-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('5d400000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active');
-- 1 and 2 may start things, 3 has everything switched off, 4 has no invite, 5 has no bot.
SELECT count(public.link_discord_server('95400000000000000' || n, u::uuid, 'Server', '9599'))
FROM (VALUES (1, '5d400000-0000-4000-8000-0000000000a1'), (2, '5d400000-0000-4000-8000-0000000000a1'),
  (3, '5d400000-0000-4000-8000-0000000000a1'), (4, '5d400000-0000-4000-8000-0000000000b1'),
  (5, '5d400000-0000-4000-8000-0000000000b1')) s(n, u) \gset ignored_
UPDATE public.discord_server_settings SET alerts_enabled = true, clips_enabled = true, recap_enabled = true
  WHERE guild_id LIKE '95400000000000000_' AND guild_id <> '954000000000000003';
UPDATE public.discord_servers SET removed_at = now() WHERE guild_id = '954000000000000005';
SET LOCAL ROLE service_role;

-- Alerts --------------------------------------------------------------------------
-- stream_id is the name of the case.

INSERT INTO public.discord_alert_posts
  (guild_id, broadcaster_id, stream_id, channel_id, message_id, state, claimed_at, first_tried_at, next_attempt_at, on_end, started_at, ended_at) VALUES
  ('954000000000000001', '1', 'a new, its inserter sends it', '1', NULL, 'sending', now(), now(), now(), 'update', now(), NULL),
  ('954000000000000001', '1', 'b inserter died', '1', NULL, 'sending', now() - interval '1 minute', now() - interval '1 minute', now() - interval '1 minute', 'update', now(), NULL),
  ('954000000000000001', '1', 'c try again later', '1', NULL, 'sending', NULL, now(), now() + interval '20 seconds', 'update', now(), NULL),
  ('954000000000000002', '1', 'd try again now', '1', NULL, 'sending', NULL, now() - interval '2 minutes', now() - interval '1 second', 'update', now(), NULL),
  ('954000000000000002', '1', 'e tried since yesterday', '1', NULL, 'sending', NULL, now() - interval '1 day', now(), 'update', now(), NULL),
  ('954000000000000001', '1', 'f still live', '1', '7', 'live', NULL, now(), now() - interval '1 hour', 'update', now(), NULL),
  ('954000000000000001', '1', 'g stream over', '1', '7', 'live', NULL, now() - interval '3 hours', now() - interval '1 hour', 'update', now(), now()),
  ('954000000000000003', '1', 'h switched off', '1', NULL, 'sending', NULL, now(), now(), 'update', now(), NULL),
  ('954000000000000004', '1', 'i no invite', '1', NULL, 'sending', NULL, now(), now(), 'update', now(), NULL),
  ('954000000000000004', '1', 'j no invite, stream over', '1', '7', 'live', NULL, now() - interval '3 hours', now(), 'update', now(), now()),
  ('954000000000000005', '1', 'k no bot, stream over', '1', '7', 'live', NULL, now() - interval '3 hours', now(), 'update', now(), now()),
  ('954000000000000005', '1', 'k no bot', '1', NULL, 'sending', NULL, now(), now(), 'update', now(), NULL),
  ('954000000000000001', '1', 'l ended', '1', '7', 'ended', NULL, now(), now(), 'update', now(), now());

SELECT is((SELECT stream_id FROM public.claim_discord_alert_posts(1)), 'g stream over', 'the limit holds, longest waiting first');
SELECT results_eq(
  $$SELECT stream_id, state, attempts, claimed_at IS NOT NULL FROM public.claim_discord_alert_posts() ORDER BY 1$$,
  $$VALUES
    ('b inserter died', 'sending', 2, true),
    ('d try again now', 'sending', 2, true),
    ('e tried since yesterday', 'sending', 2, true),
    ('h switched off', 'sending', 2, true),
    ('i no invite', 'sending', 2, true),
    ('j no invite, stream over', 'live', 2, true)$$,
  'what has to be sent or ended, also where nothing new starts: a try before may have got through');
SELECT is_empty('SELECT * FROM public.claim_discord_alert_posts()', 'nothing is handed out twice');
UPDATE public.discord_alert_posts SET claimed_at = now() - interval '1 minute' WHERE stream_id = 'd try again now';
SELECT is((SELECT stream_id FROM public.claim_discord_alert_posts()), 'd try again now', 'a claim nobody finished comes back');
UPDATE public.discord_alert_posts SET claimed_at = NULL, attempts = 0 WHERE stream_id IN ('b inserter died', 'e tried since yesterday');
SELECT results_eq(
  $$SELECT stream_id, attempts, first_tried_at = now() FROM public.claim_discord_alert_posts() ORDER BY 1$$,
  $$VALUES ('b inserter died', 1, true), ('e tried since yesterday', 1, true)$$,
  'a post that is known not to be in Discord starts over');
SELECT throws_ok($$UPDATE public.discord_alert_posts SET state = 'live' WHERE stream_id = 'd try again now'$$, '23514', NULL,
  'a post without a message id is not live');

-- Clips -----------------------------------------------------------------------------

INSERT INTO public.discord_clip_rules (id, guild_id, channel_id)
  SELECT ('5d400000-0000-4000-8000-0000000000c' || n)::uuid, '95400000000000000' || n, '1' FROM (VALUES (1), (3), (4)) s(n);
INSERT INTO public.discord_clip_posts (rule_id, twitch_clip_id, guild_id, channel_id, state, claimed_at, first_tried_at) VALUES
  ('5d400000-0000-4000-8000-0000000000c1', 'a new', '954000000000000001', '1', 'sending', now(), now()),
  ('5d400000-0000-4000-8000-0000000000c1', 'b again', '954000000000000001', '1', 'sending', NULL, now()),
  ('5d400000-0000-4000-8000-0000000000c1', 'c again, after hours', '954000000000000001', '1', 'sending', NULL, now() - interval '3 hours'),
  ('5d400000-0000-4000-8000-0000000000c1', 'd posted', '954000000000000001', '1', 'posted', NULL, now()),
  ('5d400000-0000-4000-8000-0000000000c3', 'e switched off', '954000000000000003', '1', 'sending', NULL, now()),
  ('5d400000-0000-4000-8000-0000000000c4', 'f no invite', '954000000000000004', '1', 'sending', NULL, now());
SELECT results_eq('SELECT twitch_clip_id, state, attempts FROM public.claim_discord_clip_posts() ORDER BY 1',
  $$VALUES ('b again', 'sending', 2), ('c again, after hours', 'sending', 2)$$, 'clips work the same way');
SELECT is_empty('SELECT * FROM public.claim_discord_clip_posts()', 'and are handed out once');

-- Recaps ----------------------------------------------------------------------------

INSERT INTO public.discord_recap_posts (guild_id, stream_id, stream_ids, due_at, state, claimed_at, attempts, first_tried_at) VALUES
  ('954000000000000001', 'a its time', '{a}', now(), 'waiting', NULL, 0, NULL),
  ('954000000000000001', 'b not yet', '{b}', now() + interval '1 minute', 'waiting', NULL, 0, NULL),
  ('954000000000000001', 'c from yesterday', '{c}', now() - interval '1 day', 'waiting', NULL, 0, NULL),
  ('954000000000000002', 'd again', '{d}', now() - interval '3 hours', 'sending', NULL, 7, now() - interval '2 hours'),
  ('954000000000000002', 'e being sent', '{e}', now() - interval '1 hour', 'sending', now(), 1, now()),
  ('954000000000000002', 'g not in Discord', '{g}', now() - interval '3 hours', 'sending', NULL, 0, now() - interval '2 hours'),
  ('954000000000000003', 'f switched off', '{f}', now(), 'waiting', NULL, 0, NULL);
SELECT results_eq('SELECT stream_id, state, attempts, first_tried_at = now() FROM public.claim_discord_recap_posts() ORDER BY 1',
  $$VALUES ('a its time', 'sending', 1, true), ('d again', 'sending', 8, false), ('g not in Discord', 'sending', 1, true)$$,
  'a recap starts when it is due, and is tried until it got through');
SELECT is_empty('SELECT * FROM public.claim_discord_recap_posts()', 'once');
SELECT is((SELECT string_agg(state, ',') FROM public.discord_recap_posts WHERE stream_id IN ('b not yet', 'c from yesterday', 'f switched off')),
  'waiting,waiting,waiting', 'the others are left alone');

-- Timed messages ----------------------------------------------------------------------

RESET ROLE;
INSERT INTO public.discord_built_messages (id, guild_id, name, draft)
  VALUES ('5d400000-0000-4000-8000-0000000000d1', '954000000000000001', 'Message', '{}');
SET LOCAL ROLE service_role;
INSERT INTO public.discord_message_schedules (guild_id, message_id, channel_id, next_run_at, enabled, claimed_at) VALUES
  ('954000000000000001', '5d400000-0000-4000-8000-0000000000d1', '1', now() - interval '2 minutes', true, NULL),
  ('954000000000000001', '5d400000-0000-4000-8000-0000000000d1', '2', now() - interval '1 minute', true, now() - interval '1 minute'),
  ('954000000000000001', '5d400000-0000-4000-8000-0000000000d1', '3', now() + interval '1 minute', true, NULL),
  ('954000000000000001', '5d400000-0000-4000-8000-0000000000d1', '4', now(), false, NULL),
  ('954000000000000001', '5d400000-0000-4000-8000-0000000000d1', '5', now(), true, now()),
  ('954000000000000004', '5d400000-0000-4000-8000-0000000000d1', '6', now(), true, NULL);
SELECT results_eq('SELECT channel_id, attempts, claimed_at = now(), first_tried_at = now() FROM public.claim_discord_message_schedules(1)',
  $$VALUES ('1', 1, true, true)$$, 'the timed message that waits longest');
SELECT results_eq('SELECT channel_id FROM public.claim_discord_message_schedules()', $$VALUES ('2')$$, 'then the one whose claim was never finished');
SELECT is_empty('SELECT * FROM public.claim_discord_message_schedules()', 'and no other');
SELECT throws_ok($$UPDATE public.discord_message_schedules SET timezone = 'Mars/Olympus' WHERE channel_id = '1'$$, '22023', NULL,
  'a time zone has to exist');

-- Two processes at the same moment ------------------------------------------------------
-- Every claim skips the rows another process is taking.

SELECT ok(prosrc LIKE '%SKIP LOCKED%', proname || ' skips rows that are being taken')
FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'claim\_discord\_%' ORDER BY proname;

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
