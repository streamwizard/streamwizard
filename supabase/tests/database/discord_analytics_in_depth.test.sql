-- More about a server, and what is counted per member (20270307110000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d900000-0000-4000-8000-0000000000a1', 'discord-in-depth@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5d900000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active');
SELECT count(public.link_discord_server('95900000000000000' || n, '5d900000-0000-4000-8000-0000000000a1', 'Server', '9599'))
FROM generate_series(1, 2) n \gset ignored_

CREATE FUNCTION pg_temp.add(p_at timestamptz, p_more jsonb, p_guild text DEFAULT '959000000000000001') RETURNS boolean LANGUAGE sql AS $$
  SELECT public.add_discord_activity(gen_random_uuid(), p_at, jsonb_build_array('{"seconds": 60, "members": 10}'::jsonb || p_more || jsonb_build_object('guild_id', p_guild)));
$$;
CREATE FUNCTION pg_temp.person(p_id text, p_messages integer, p_voice integer DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('people', jsonb_build_array(jsonb_build_object('id', p_id, 'messages', p_messages, 'reactions', 1, 'voice_seconds', p_voice)));
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- The switches --------------------------------------------------------------------

UPDATE public.discord_server_settings SET analytics_members_enabled = true, analytics_leaderboard_enabled = true WHERE guild_id = '959000000000000001';
SELECT results_eq($$SELECT analytics_members_enabled, analytics_leaderboard_enabled FROM public.discord_server_settings WHERE guild_id = '959000000000000001'$$,
  $$VALUES (false, false)$$, 'without the counting nothing is counted per member');
UPDATE public.discord_server_settings SET analytics_enabled = true WHERE guild_id LIKE '95900000000000000%';

SELECT pg_temp.add('2027-01-15 12:00+00', pg_temp.person('1', 5)) \gset ignored_
SELECT is_empty($$SELECT 1 FROM public.discord_daily_activity WHERE guild_id = '959000000000000001'$$, 'who wrote is not saved while that is off');
SELECT results_eq($$SELECT active_members FROM public.discord_analytics_days WHERE guild_id = '959000000000000001'$$, $$VALUES (NULL::integer)$$, 'and nobody knows how many there were');

UPDATE public.discord_server_settings SET analytics_members_enabled = true, analytics_leaderboard_enabled = true WHERE guild_id = '959000000000000001';
SELECT ok((SELECT analytics_leaderboard_enabled FROM public.discord_server_settings WHERE guild_id = '959000000000000001'), 'with it, it can go on');

-- Adding --------------------------------------------------------------------------

SELECT pg_temp.add('2027-01-16 12:00+00', '{"left_early": 1, "replies": 2, "files": 3, "thread_messages": 4, "voice_peak": 5, "boosts": 6, "emoji": [{"emoji": "👍", "times": 2}, {"emoji": "<:hi:1>", "times": 1}]}') \gset ignored_
SELECT results_eq($$SELECT active_members FROM public.discord_analytics_days WHERE guild_id = '959000000000000001' AND day = '2027-01-16'$$, $$VALUES (0)$$, 'a quiet minute has nobody');
SELECT pg_temp.add('2027-01-16 12:01+00', '{"left_early": 1, "replies": 1, "files": 1, "thread_messages": 1, "voice_peak": 2, "emoji": [{"emoji": "👍", "times": 3}]}') \gset ignored_
SELECT results_eq($$SELECT left_early, replies, files, thread_messages, voice_peak, boosts FROM public.discord_analytics_days WHERE guild_id = '959000000000000001' AND day = '2027-01-16'$$,
  $$VALUES (2, 3, 4, 5, 5, 6)$$, 'numbers add up, the most people at once stays, and so do the boosts');
SELECT results_eq($$SELECT * FROM public.discord_analytics_top_emoji('959000000000000001', '2027-01-01', '2027-01-31', 5)$$,
  $$VALUES ('👍', 5::bigint), ('<:hi:1>', 1)$$, 'the emoji people use most come first');

INSERT INTO public.discord_activity_opt_outs (guild_id, user_id) VALUES ('959000000000000001', '9');
SELECT pg_temp.add('2027-01-17 12:00+00', pg_temp.person('1', 5, 60)) \gset ignored_
SELECT pg_temp.add('2027-01-17 12:01+00', pg_temp.person('1', 1)) \gset ignored_
SELECT pg_temp.add('2027-01-17 12:02+00', pg_temp.person('2', 9)) \gset ignored_
SELECT pg_temp.add('2027-01-17 12:03+00', pg_temp.person('9', 9)) \gset ignored_
SELECT pg_temp.add('2027-01-18 12:00+00', pg_temp.person('1', 1)) \gset ignored_
SELECT pg_temp.add('2027-01-18 12:00+00', pg_temp.person('1', 1), '959000000000000002') \gset ignored_
SELECT results_eq($$SELECT user_id, messages_sent, reactions_added, voice_seconds FROM public.discord_daily_activity WHERE guild_id = '959000000000000001' AND activity_date = '2027-01-17' ORDER BY 1$$,
  $$VALUES ('1', 6, 2, 60), ('2', 9, 1, 0)$$, 'a member has one row a day, and who said no has none');
SELECT is((SELECT count(*) FROM public.discord_daily_activity WHERE guild_id = '959000000000000002'), 0::bigint, 'another server is not counted per member');
SELECT is((SELECT active_members FROM public.discord_analytics_days WHERE guild_id = '959000000000000001' AND day = '2027-01-17'), 2, 'the day knows how many there were');

-- Reading -------------------------------------------------------------------------

SELECT results_eq($$SELECT * FROM public.discord_analytics_top_members('959000000000000001', '2027-01-17', '2027-01-18', 10)$$,
  $$VALUES ('2', 9::bigint, 1::bigint, 0::bigint, 1::bigint), ('1', 7, 3, 60, 2)$$, 'who wrote most comes first');
SELECT results_eq($$SELECT user_id FROM public.discord_analytics_top_members('959000000000000001', '2027-01-17', '2027-01-18', 1)$$,
  $$VALUES ('2'), ('1')$$, 'the first of every list is in it');
SELECT results_eq($$SELECT * FROM public.discord_analytics_member_groups('959000000000000001', '2027-01-17', '2027-01-18')$$,
  $$VALUES (1::bigint, 1::bigint), (2, 1)$$, 'how many were there on how many days');
SELECT results_eq($$SELECT * FROM public.discord_analytics_member_rank('959000000000000001', '1', '2027-01-17', '2027-01-18')$$,
  $$VALUES (7::bigint, 3::bigint, 60::bigint, 2::bigint, 2::bigint, 1::bigint)$$, 'somebody can see their own place');
SELECT is_empty($$SELECT * FROM public.discord_analytics_member_rank('959000000000000001', '9', '2027-01-17', '2027-01-18')$$, 'and nothing when they said no');

-- What goes -----------------------------------------------------------------------

SELECT public.forget_departed_discord_members('959000000000000001', ARRAY['1', '5']) \gset ignored_
SELECT results_eq($$SELECT DISTINCT user_id FROM public.discord_daily_activity WHERE guild_id = '959000000000000001'$$, $$VALUES ('1')$$, 'who left is gone');
SELECT pg_temp.add('2027-01-17 12:04+00', pg_temp.person('1', 1)) \gset ignored_
SELECT is((SELECT active_members FROM public.discord_analytics_days WHERE guild_id = '959000000000000001' AND day = '2027-01-17'), 2, 'but was there that day');

INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date, messages_sent)
SELECT g, '1', (now() - v::interval)::date, 1 FROM unnest(ARRAY['92 days', '90 days']) v, unnest(ARRAY['959000000000000001', '959000000000000008']) g;
INSERT INTO public.discord_analytics_emoji_days (guild_id, day, emoji) SELECT '959000000000000001', (now() - v::interval)::date, 'x' FROM unnest(ARRAY['25 months', '23 months']) v;
RESET ROLE;
SELECT public.purge_discord_analytics() \gset ignored_
SELECT is((SELECT count(*) FROM public.discord_daily_activity WHERE guild_id = '959000000000000001' AND activity_date BETWEEN now()::date - 95 AND now()::date - 85), 1::bigint, 'a member''s days go after 90 days');
SELECT is((SELECT count(*) FROM public.discord_daily_activity WHERE guild_id = '959000000000000008'), 2::bigint, 'our own server keeps its own period');
SELECT is((SELECT count(*) FROM public.discord_analytics_emoji_days WHERE emoji = 'x'), 1::bigint, 'emoji go after 24 months');

SET LOCAL ROLE service_role;
UPDATE public.discord_server_settings SET analytics_enabled = false WHERE guild_id = '959000000000000001';
SELECT ok((SELECT NOT analytics_members_enabled AND NOT analytics_leaderboard_enabled FROM public.discord_server_settings WHERE guild_id = '959000000000000001'), 'stopping the counting stops it per member too');
SELECT is_empty($$SELECT 1 FROM public.discord_daily_activity WHERE guild_id = '959000000000000001'$$, 'and erases it');
SELECT isnt_empty($$SELECT 1 FROM public.discord_analytics_days WHERE guild_id = '959000000000000001'$$, 'but keeps the totals');

SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.discord_analytics_top_members('959000000000000001', '2027-01-17', '2027-01-18', 1)$$, '42501', NULL, 'a signed-in user cannot ask who is on top');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
