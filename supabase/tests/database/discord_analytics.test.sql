-- How busy a server is (20270307100000): add_discord_activity(), the two
-- functions the dashboard reads with, and what goes after a while.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d800000-0000-4000-8000-0000000000a1', 'discord-analytics@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES ('5d800000-0000-4000-8000-0000000000a1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_user_id, twitch_username)
  VALUES ('5d800000-0000-4000-8000-0000000000a1', '958001', 'analyticstest');
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5d800000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active');
SELECT count(public.link_discord_server('95800000000000000' || n, '5d800000-0000-4000-8000-0000000000a1', 'Server', '9599'))
FROM generate_series(1, 3) n \gset ignored_
UPDATE public.discord_server_settings SET analytics_enabled = true, analytics_time_zone = 'Europe/Amsterdam' WHERE guild_id = '958000000000000001';
UPDATE public.discord_server_settings SET analytics_enabled = true WHERE guild_id = '958000000000000002';

CREATE FUNCTION pg_temp.add(p_id integer, p_at timestamptz, p_messages integer, p_guild text DEFAULT '958000000000000001')
RETURNS boolean LANGUAGE sql AS $$
  SELECT public.add_discord_activity(('5d800000-0000-4000-8000-' || lpad(p_id::text, 12, '0'))::uuid, p_at, jsonb_build_array(jsonb_build_object(
    'guild_id', p_guild, 'seconds', 60, 'members', 100 + p_id, 'joins', 2, 'leaves', 1, 'channels', jsonb_build_array(
      jsonb_build_object('id', '11', 'messages', p_messages, 'reactions', 1, 'voice_seconds', 0),
      jsonb_build_object('id', '12', 'messages', 0, 'reactions', 0, 'voice_seconds', 120)))));
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role, authenticated;
SET LOCAL ROLE service_role;

-- Adding ---------------------------------------------------------------------------

SELECT ok(pg_temp.add(1, '2027-01-15 20:10+00', 5), 'a minute is saved');
SELECT ok(NOT pg_temp.add(1, '2027-01-15 20:10+00', 5), 'the same one again is not');
SELECT ok(pg_temp.add(2, '2027-01-15 20:11+00', 3), 'the next one is');
SELECT results_eq($$SELECT day, messages, reactions, voice_seconds, joins, leaves, members, counted_seconds, live_seconds
  FROM public.discord_analytics_days WHERE guild_id = '958000000000000001'$$,
  $$VALUES (date '2027-01-15', 8, 2, 240, 4, 2, 102, 120, 0)$$, 'they add up to one day, with the last number of members');
SELECT results_eq($$SELECT hour_at, messages, voice_seconds, counted_seconds FROM public.discord_analytics_hours WHERE guild_id = '958000000000000001'$$,
  $$VALUES (timestamptz '2027-01-15 20:00+00', 8, 240, 120)$$, 'and to one hour');
SELECT results_eq($$SELECT channel_id, messages, reactions, voice_seconds FROM public.discord_analytics_channel_days
  WHERE guild_id = '958000000000000001' ORDER BY 1$$, $$VALUES ('11', 8, 2, 0), ('12', 0, 0, 240)$$, 'and per channel');
SELECT is_empty($$SELECT * FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'$$, 'without a stream there is no row for one');

SELECT pg_temp.add(3, '2027-01-15 23:30+00', 1) \gset ignored_
SELECT results_eq($$SELECT day, messages FROM public.discord_analytics_days WHERE guild_id = '958000000000000001' ORDER BY 1$$,
  $$VALUES (date '2027-01-15', 8), (date '2027-01-16', 1)$$, 'a day ends at midnight in the time zone of the server');
SELECT pg_temp.add(4, '2027-07-15 22:30+00', 1) \gset ignored_
SELECT ok(EXISTS (SELECT 1 FROM public.discord_analytics_days WHERE guild_id = '958000000000000001' AND day = '2027-07-16'), 'in summer time too');

SELECT ok(pg_temp.add(5, '2027-01-15 20:10+00', 5, '958000000000000003'), 'a server that has it off is no error');
SELECT ok(pg_temp.add(6, '2027-01-15 20:10+00', 5, '958000000000000009'), 'nor is one that is gone');
SELECT is((SELECT count(*) FROM public.discord_analytics_days WHERE guild_id IN ('958000000000000003', '958000000000000009')), 0::bigint, 'but nothing is saved for them');
SELECT ok(public.add_discord_activity(gen_random_uuid(), '2027-01-15 20:10+00', '[{"guild_id": "958000000000000002", "seconds": 60}]'), 'a minute in which nothing happened');
SELECT results_eq($$SELECT messages, joins, members, counted_seconds FROM public.discord_analytics_days WHERE guild_id = '958000000000000002'$$,
  $$VALUES (0, 0, NULL::integer, 60)$$, 'counts as a quiet one');

-- Live or not ----------------------------------------------------------------------

RESET ROLE;
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, is_live, stream_id, title, stream_started_at)
  VALUES ('958001', 'analyticstest', true, 's1', 'First', '2027-02-01 19:00+00');
SET LOCAL ROLE service_role;
SELECT pg_temp.add(10, '2027-02-01 18:59+00', 1) \gset ignored_
SELECT pg_temp.add(11, '2027-02-01 19:05+00', 10) \gset ignored_
SELECT results_eq($$SELECT messages, live_messages, live_seconds, live_voice_seconds FROM public.discord_analytics_days
  WHERE guild_id = '958000000000000001' AND day = '2027-02-01'$$, $$VALUES (11, 10, 60, 120)$$, 'only what happens during the stream counts as live');
SELECT results_eq($$SELECT stream_id, title, started_at, ended_at, messages, voice_seconds, joins FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'$$,
  $$VALUES ('s1', 'First', timestamptz '2027-02-01 19:04+00', timestamptz '2027-02-01 19:05+00', 10, 120, 2)$$, 'and the stream has its own row, from when we counted');

RESET ROLE;
UPDATE public.broadcaster_live_status SET is_live = false, stream_ended_at = '2027-02-01 20:00+00' WHERE broadcaster_id = '958001';
SET LOCAL ROLE service_role;
SELECT pg_temp.add(12, '2027-02-01 19:59+00', 4) \gset ignored_
SELECT pg_temp.add(13, '2027-02-01 20:01+00', 7) \gset ignored_
SELECT results_eq($$SELECT messages, ended_at FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'$$,
  $$VALUES (14, timestamptz '2027-02-01 19:59+00')$$, 'a minute that arrives after the stream still belongs to it, one of later does not');

RESET ROLE;
UPDATE public.broadcaster_live_status SET is_live = true, stream_id = 's2', stream_started_at = '2027-02-01 20:10+00', stream_ended_at = NULL WHERE broadcaster_id = '958001';
SET LOCAL ROLE service_role;
SELECT pg_temp.add(14, '2027-02-01 20:12+00', 1) \gset ignored_
SELECT results_eq($$SELECT stream_id, messages FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'$$,
  $$VALUES ('s1', 15)$$, 'a stream that dropped and came back is one');
SELECT pg_temp.add(15, '2027-02-01 21:12+00', 1) \gset ignored_
SELECT results_eq($$SELECT stream_id, messages FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'$$,
  $$VALUES ('s1', 16)$$, 'and stays one, however long its second part takes');

RESET ROLE;
UPDATE public.broadcaster_live_status SET stream_id = 's3', stream_started_at = '2027-02-02 19:00+00' WHERE broadcaster_id = '958001';
SET LOCAL ROLE service_role;
SELECT pg_temp.add(16, '2027-02-02 19:10+00', 1) \gset ignored_
SELECT is((SELECT count(*) FROM public.discord_analytics_streams WHERE guild_id = '958000000000000001'), 2::bigint, 'the next evening is another one');

-- Reading --------------------------------------------------------------------------

INSERT INTO public.discord_analytics_channel_days (guild_id, day, channel_id, messages, voice_seconds) VALUES
  ('958000000000000002', '2027-03-01', '21', 50, 0), ('958000000000000002', '2027-03-08', '21', 10, 0),
  ('958000000000000002', '2027-03-08', '22', 30, 5), ('958000000000000002', '2027-03-09', '22', 1, 0),
  ('958000000000000002', '2027-03-02', '23', 9, 0), ('958000000000000002', '2027-02-28', '21', 99, 0);
SELECT results_eq($$SELECT channel_id, messages, voice_seconds, messages_before FROM public.discord_analytics_top_channels('958000000000000002', '2027-03-01', '2027-03-08', '2027-03-08')$$,
  $$VALUES ('22', 30::bigint, 5::bigint, 0::bigint), ('21', 10, 0, 50)$$, 'the busiest channel first, next to the period before, both ends included');

SELECT results_eq($$SELECT * FROM public.discord_analytics_week('958000000000000001', '2027-01-15', '2027-01-15', 'Europe/Amsterdam')$$,
  $$VALUES (5, 21, 8::bigint, 240::bigint, 120::bigint)$$, 'the hours of the week are in the time zone of the server');
SELECT results_eq($$SELECT weekday, hour FROM public.discord_analytics_week('958000000000000001', '2027-01-16', '2027-01-16', 'Europe/Amsterdam')$$,
  $$VALUES (6, 0)$$, 'and so are the days it looks at');

-- What goes ------------------------------------------------------------------------

DELETE FROM public.discord_analytics_hours WHERE guild_id LIKE '95800000000000000%';
DELETE FROM public.discord_analytics_days WHERE guild_id LIKE '95800000000000000%';
INSERT INTO public.discord_analytics_hours (guild_id, hour_at) SELECT '958000000000000001', date_trunc('hour', now()) - v::interval FROM unnest(ARRAY['92 days', '90 days']) v;
INSERT INTO public.discord_analytics_days (guild_id, day) SELECT '958000000000000001', (now() - v::interval)::date FROM unnest(ARRAY['25 months', '23 months']) v;
RESET ROLE;
SELECT public.purge_discord_analytics() \gset ignored_
SELECT is((SELECT count(*) FROM public.discord_analytics_hours WHERE guild_id = '958000000000000001'), 1::bigint, 'hours go after 90 days');
SELECT is((SELECT count(*) FROM public.discord_analytics_days WHERE guild_id = '958000000000000001'), 1::bigint, 'days after 24 months');

-- Who may --------------------------------------------------------------------------

SELECT throws_ok($$UPDATE public.discord_server_settings SET analytics_time_zone = 'Mars/Base' WHERE guild_id = '958000000000000001'$$,
  '22023', NULL, 'a time zone has to exist');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.discord_analytics_days$$, '42501', NULL, 'a signed-in user cannot read the tables');
SELECT throws_ok($$SELECT public.add_discord_activity(gen_random_uuid(), now(), '[]')$$, '42501', NULL, 'nor add anything');
SELECT throws_ok($$SELECT * FROM public.discord_analytics_week('958000000000000001', '2027-01-15', '2027-01-15', 'UTC')$$, '42501', NULL, 'nor ask for the hours of the week');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
