-- delete_discord_member_activity erases one member's activity in one guild and
-- can opt them out; increment_daily_activity ignores opted-out members.
-- Both are service role only (20261222141000). forget_departed_discord_members
-- erases everybody who isn't in a server any more, and our own server keeps what
-- it counts for 13 months (20270308100200).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

-- Member A in guilds G1 and G2, member B in G1.
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date, messages_sent) VALUES
  ('swp-g1', 'swp-a', '2026-12-01', 3),
  ('swp-g1', 'swp-a', '2026-12-02', 4),
  ('swp-g2', 'swp-a', '2026-12-01', 5),
  ('swp-g1', 'swp-b', '2026-12-01', 6);
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) VALUES
  ('swp-g1', 'swp-a', 'swp-c1'),
  ('swp-g1', 'swp-b', 'swp-c1');
INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) VALUES
  ('swp-g1', 'swp-a', 1),
  ('swp-g1', 'swp-b', 2);

-- Grants -----------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.delete_discord_member_activity(text, text, boolean)', 'EXECUTE'),
  'anon cannot erase member activity');
SELECT ok(NOT has_function_privilege('authenticated', 'public.delete_discord_member_activity(text, text, boolean)', 'EXECUTE'),
  'authenticated cannot erase member activity');
SELECT ok(NOT has_table_privilege('authenticated', 'public.discord_activity_opt_outs', 'SELECT, INSERT, DELETE'),
  'authenticated cannot read or change opt-outs');

SET LOCAL ROLE service_role;

-- Leaving the server: erase, no opt-out ------------------------------------------
SELECT lives_ok($$SELECT public.delete_discord_member_activity('swp-g1', 'swp-a')$$, 'service_role erases a member');
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE guild_id = 'swp-g1' AND user_id = 'swp-a'), 0,
  'daily activity is gone');
SELECT is((SELECT count(*)::int FROM public.discord_voice_sessions WHERE guild_id = 'swp-g1' AND user_id = 'swp-a'), 0,
  'voice sessions are gone');
SELECT is((SELECT count(*)::int FROM public.discord_guild_members WHERE guild_id = 'swp-g1' AND user_id = 'swp-a'), 0,
  'member row is gone');
SELECT is((SELECT count(*)::int FROM public.discord_activity_opt_outs WHERE user_id = 'swp-a'), 0,
  'leaving does not opt the member out');
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE guild_id = 'swp-g2' AND user_id = 'swp-a'), 1,
  'the same member in another guild keeps their activity');
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE user_id = 'swp-b')
        + (SELECT count(*)::int FROM public.discord_voice_sessions WHERE user_id = 'swp-b')
        + (SELECT count(*)::int FROM public.discord_guild_members WHERE user_id = 'swp-b'), 3,
  'other members keep their activity');

-- /privacy delete: erase and opt out ----------------------------------------------
SELECT lives_ok($$SELECT public.delete_discord_member_activity('swp-g1', 'swp-b', true)$$, 'service_role opts a member out');
SELECT is((SELECT count(*)::int FROM public.discord_activity_opt_outs WHERE guild_id = 'swp-g1' AND user_id = 'swp-b'), 1,
  'the member is opted out');

SELECT public.increment_daily_activity('swp-g1', 'swp-b', '2026-12-03', 1, 0, 0, 0);
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE user_id = 'swp-b'), 0,
  'an opted-out member is not counted');

SELECT public.increment_daily_activity('swp-g1', 'swp-a', '2026-12-03', 1, 0, 0, 0);
SELECT is((SELECT messages_sent FROM public.discord_daily_activity
           WHERE guild_id = 'swp-g1' AND user_id = 'swp-a' AND activity_date = '2026-12-03'), 1,
  'a member who did not opt out is still counted');

-- Somebody who left while the bot was away -------------------------------------------
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date, messages_sent) VALUES
  ('swp-g3', 'swp-stays', '2026-12-01', 1),
  ('swp-g3', 'swp-left', '2026-12-01', 1),
  ('swp-g4', 'swp-left', '2026-12-01', 1);
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) VALUES
  ('swp-g3', 'swp-stays', 'swp-c1'), ('swp-g3', 'swp-left', 'swp-c1');
INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) VALUES
  ('swp-g3', 'swp-stays', 1), ('swp-g3', 'swp-left', 2);
INSERT INTO public.discord_activity_opt_outs (guild_id, user_id) VALUES ('swp-g3', 'swp-left');

SELECT throws_ok($$SELECT public.forget_departed_discord_members('swp-g3', '{}')$$, '22023', NULL,
  'an empty member list is never right, so nobody is erased');
SELECT public.forget_departed_discord_members('swp-g3', ARRAY['swp-stays', 'swp-new']);
SELECT results_eq($$
  SELECT user_id FROM public.discord_daily_activity WHERE guild_id = 'swp-g3'
  UNION ALL SELECT user_id FROM public.discord_voice_sessions WHERE guild_id = 'swp-g3'
  UNION ALL SELECT user_id FROM public.discord_guild_members WHERE guild_id = 'swp-g3'$$,
  $$VALUES ('swp-stays'), ('swp-stays'), ('swp-stays')$$, 'everything about who left is gone, and only that');
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE guild_id = 'swp-g4'), 1, 'in that server only');
SELECT is((SELECT count(*)::int FROM public.discord_activity_opt_outs WHERE guild_id = 'swp-g3'), 1, 'who said no stays on that list');

-- 13 months in our own server ----------------------------------------------------------
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date, messages_sent) VALUES
  ('swp-g5', 'swp-a', (now() - interval '13 months 2 days')::date, 1),
  ('swp-g5', 'swp-a', (now() - interval '13 months' + interval '2 days')::date, 1);
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id, joined_at) VALUES
  ('swp-g5', 'swp-a', 'old', now() - interval '13 months 2 days'),
  ('swp-g5', 'swp-a', 'new', now() - interval '13 months' + interval '2 days');
RESET ROLE;
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_discord_analytics(integer)', 'EXECUTE'), 'a signed-in user cannot run the clean-up');
SELECT public.purge_discord_analytics();
SELECT is((SELECT count(*)::int FROM public.discord_daily_activity WHERE guild_id = 'swp-g5'), 1, 'a day goes after 13 months');
SELECT is((SELECT string_agg(channel_id, ',') FROM public.discord_voice_sessions WHERE guild_id = 'swp-g5'), 'new', 'and so does a visit to a voice channel');

SELECT * FROM finish();
ROLLBACK;
