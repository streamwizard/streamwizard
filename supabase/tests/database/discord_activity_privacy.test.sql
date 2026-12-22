-- delete_discord_member_activity erases one member's activity in one guild and
-- can opt them out; increment_daily_activity ignores opted-out members.
-- Both are service role only (20261222141000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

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
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
