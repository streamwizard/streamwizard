-- The 30 days before the counting started (20270307120000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5da00000-0000-4000-8000-0000000000a1', 'discord-history@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES ('5da00000-0000-4000-8000-0000000000a1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_user_id, twitch_username)
  VALUES ('5da00000-0000-4000-8000-0000000000a1', '960001', 'historytest');
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5da00000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active');
SELECT count(public.link_discord_server('96000000000000000' || n, '5da00000-0000-4000-8000-0000000000a1', 'Server', '9599'))
FROM generate_series(1, 3) n \gset ignored_
UPDATE public.discord_server_settings SET analytics_enabled = true, analytics_time_zone = 'Europe/Amsterdam' WHERE guild_id <> '960000000000000003' AND guild_id LIKE '96000000000000000%';

-- The first one counts since 2026-03-01 13:00 in Amsterdam. Two streams, of which the first dropped for a moment.
INSERT INTO public.discord_analytics_hours (guild_id, hour_at, messages, counted_seconds) VALUES ('960000000000000001', '2026-03-01 12:00+00', 5, 600);
INSERT INTO public.discord_analytics_days (guild_id, day, messages, counted_seconds) VALUES ('960000000000000001', '2026-03-01', 5, 600);
INSERT INTO public.vods (broadcaster_id, stream_id, started_at) VALUES
  ('960001', 'h1', '2026-02-10 19:00+00'), ('960001', 'h2', '2026-02-10 20:10+00'), ('960001', 'h3', '2026-02-12 22:30+00'), ('960001', 'h4', '2026-02-14 19:00+00');
INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, viewer_count, title, recorded_at, offset_seconds) VALUES
  ('h1', '960001', 1, 'First', '2026-02-10 19:30+00', 1800), ('h1', '960001', 1, 'First', '2026-02-10 20:00+00', 3600),
  ('h2', '960001', 1, 'Second', '2026-02-10 21:00+00', 3000), ('h3', '960001', 1, 'Late', '2026-02-12 23:30+00', 3600);
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- Preparing -----------------------------------------------------------------------

SELECT count(public.open_discord_history('96000000000000000' || n)) FROM generate_series(1, 3) n \gset ignored_
SELECT results_eq($$SELECT from_at, until_at, finished_at FROM public.discord_analytics_history WHERE guild_id = '960000000000000001'$$,
  $$VALUES (timestamptz '2026-01-29 23:00+00', timestamptz '2026-03-01 12:00+00', NULL::timestamptz)$$, '30 whole days, up to where the counting started');
SELECT is((SELECT until_at FROM public.discord_analytics_history WHERE guild_id = '960000000000000002'), now(), 'or up to now');
SELECT is_empty($$SELECT 1 FROM public.discord_analytics_history WHERE guild_id = '960000000000000003'$$, 'nothing where the counting is off');
SELECT is((SELECT count(*) FROM public.discord_analytics_days WHERE guild_id = '960000000000000001' AND read_seconds = 86400), 30::bigint, 'every day is there');
SELECT results_eq($$SELECT messages, counted_seconds, read_seconds FROM public.discord_analytics_days WHERE guild_id = '960000000000000001' AND day = '2026-03-01'$$,
  $$VALUES (5, 600, 46800)$$, 'the day it started has both, and keeps what was counted');
SELECT results_eq($$SELECT sum(read_seconds), max(read_seconds), max(counted_seconds) FILTER (WHERE read_seconds > 0) FROM public.discord_analytics_hours WHERE guild_id = '960000000000000001'$$,
  $$VALUES (2638800::bigint, 3600, 0)$$, 'and so is every hour');
SELECT results_eq($$SELECT stream_id, title, started_at, ended_at, messages FROM public.discord_analytics_streams WHERE guild_id = '960000000000000001' ORDER BY started_at$$,
  $$VALUES ('h1', 'Second', timestamptz '2026-02-10 19:00+00', timestamptz '2026-02-10 21:00+00', 0),
    ('h3', 'Late', '2026-02-12 22:30+00', '2026-02-12 23:30+00', 0)$$, 'the streams we know of, and one that dropped is one');
SELECT results_eq($$SELECT day, live_read_seconds, live_seconds FROM public.discord_analytics_days WHERE guild_id = '960000000000000001' AND live_read_seconds > 0 ORDER BY 1$$,
  $$VALUES (date '2026-02-10', 7200, 0), (date '2026-02-12', 1800, 0), (date '2026-02-13', 1800, 0)$$, 'a stream past midnight counts on both days');

-- Adding --------------------------------------------------------------------------

SELECT ok(public.add_discord_history('960000000000000001', '21', '20', '[
  {"at": "2026-02-10T18:45:00Z", "messages": 1, "reactions": 0, "replies": 0, "files": 0, "thread_messages": 0, "emoji": []},
  {"at": "2026-02-10T19:00:00Z", "messages": 10, "reactions": 3, "replies": 2, "files": 1, "thread_messages": 4, "emoji": [{"emoji": "👍", "times": 2}, {"emoji": "🎉", "times": 1}]},
  {"at": "2026-02-10T19:15:00Z", "messages": 5, "reactions": 1, "replies": 0, "files": 0, "thread_messages": 0, "emoji": [{"emoji": "👍", "times": 1}]},
  {"at": "2026-02-10T23:15:00Z", "messages": 7, "reactions": 0, "replies": 0, "files": 0, "thread_messages": 0, "emoji": []}]'), 'a channel is saved');
SELECT ok(NOT public.add_discord_history('960000000000000001', '21', '20', '[{"at": "2026-02-10T19:00:00Z", "messages": 10}]'), 'the same one again is not');
SELECT ok(public.add_discord_history('960000000000000001', '20', '20', '[{"at": "2026-02-10T19:00:00Z", "messages": 1, "reactions": 0, "replies": 0, "files": 0, "thread_messages": 0, "emoji": []}]'), 'another one under the same name is');
SELECT ok(public.add_discord_history('960000000000000001', '22', '22', '[]'), 'and so is an empty one');
SELECT results_eq($$SELECT day, messages, reactions, replies, files, thread_messages, live_messages, voice_seconds FROM public.discord_analytics_days
  WHERE guild_id = '960000000000000001' AND messages > 0 AND counted_seconds = 0 ORDER BY 1$$,
  $$VALUES (date '2026-02-10', 17, 4, 2, 1, 4, 16, 0), (date '2026-02-11', 7, 0, 0, 0, 0, 0, 0)$$, 'per day in the time zone of the server, during a stream or not');
SELECT results_eq($$SELECT hour_at, messages FROM public.discord_analytics_hours WHERE guild_id = '960000000000000001' AND messages > 0 AND counted_seconds = 0 ORDER BY 1$$,
  $$VALUES (timestamptz '2026-02-10 18:00+00', 1), ('2026-02-10 19:00+00', 16), ('2026-02-10 23:00+00', 7)$$, 'per hour');
SELECT results_eq($$SELECT channel_id, day, messages, reactions FROM public.discord_analytics_channel_days WHERE guild_id = '960000000000000001' ORDER BY 2$$,
  $$VALUES ('20', date '2026-02-10', 17, 4), ('20', '2026-02-11', 7, 0)$$, 'and under the channel it counts for');
SELECT results_eq($$SELECT * FROM public.discord_analytics_top_emoji('960000000000000001', '2026-02-10', '2026-02-10', 5)$$, $$VALUES ('👍', 3::bigint), ('🎉', 1)$$, 'with the emoji');
SELECT is((SELECT messages FROM public.discord_analytics_streams WHERE guild_id = '960000000000000001' AND stream_id = 'h1'), 16, 'a stream has what was written during it');
SELECT results_eq($$SELECT weekday, hour, messages, counted_seconds, read_seconds FROM public.discord_analytics_week('960000000000000001', '2026-02-10', '2026-02-10', 'Europe/Amsterdam') WHERE messages > 1$$,
  $$VALUES (2, 20, 16::bigint, 0::bigint, 3600::bigint)$$, 'the hours of the week say how much was read back');

-- Once ----------------------------------------------------------------------------

UPDATE public.discord_analytics_history SET finished_at = now() WHERE guild_id = '960000000000000001';
SELECT public.open_discord_history('960000000000000001') \gset ignored_
SELECT ok((SELECT finished_at IS NOT NULL FROM public.discord_analytics_history WHERE guild_id = '960000000000000001'), 'a server has this once');
SELECT ok(NOT public.add_discord_history('960000000000000001', '29', '29', '[]'), 'and nothing is added after it is done');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.discord_analytics_history$$, '42501', NULL, 'a signed-in user cannot read the table');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
