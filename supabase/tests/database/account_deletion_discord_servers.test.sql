-- Account deletion and streamers' Discord servers (20270228103000): the servers
-- somebody added the bot to go with everything in them, and what other
-- streamers' servers know about them as a viewer goes too.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

-- a deletes their account. b has a server of their own, and stays.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d800000-0000-4000-8000-0000000000a1', 'discord-deletion-a@test.local', '{"provider":"twitch"}', '{"provider_id":"swtest-958a","nickname":"deletion_a"}'),
  ('5d800000-0000-4000-8000-0000000000b1', 'discord-deletion-b@test.local', '{"provider":"twitch"}', '{"provider_id":"swtest-958b","nickname":"deletion_b"}');
SELECT is((SELECT twitch_user_id FROM public.integrations_twitch WHERE user_id = '5d800000-0000-4000-8000-0000000000a1'), 'swtest-958a',
  'the Twitch account is known');
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
  VALUES ('5d800000-0000-4000-8000-0000000000a1', '95801', 'deletion_a');

SELECT count(public.link_discord_server(g, u::uuid, 'Server', '95899')) FROM (VALUES
  ('958000000000000001', '5d800000-0000-4000-8000-0000000000a1'), ('958000000000000002', '5d800000-0000-4000-8000-0000000000a1'),
  ('958000000000000003', '5d800000-0000-4000-8000-0000000000b1')) s(g, u) \gset ignored_
INSERT INTO public.discord_built_messages (guild_id, name, draft)
  SELECT '95800000000000000' || n, 'Rules', '{}' FROM generate_series(1, 3) n;

-- In b's server a is a viewer: once with the Discord account of their profile,
-- once with another one that is linked to their Twitch account.
SELECT count(public.link_discord_viewer(d, t, 'viewer', 'Viewer')) FROM (VALUES
  ('95801', 'swtest-958x'), ('95802', 'swtest-958a'), ('95803', 'swtest-958c')) s(d, t) \gset ignored_
INSERT INTO public.discord_server_viewers (guild_id, discord_user_id)
  SELECT '958000000000000003', d FROM unnest(ARRAY['95801', '95802', '95803']) d;
INSERT INTO public.discord_role_grants (guild_id, discord_user_id, twitch_user_id, role_id, source, source_key, state, already_had) VALUES
  ('958000000000000003', '95801', 'swtest-958x', '1', 'twitch', 'deletion-test: a on', 'active', false),
  ('958000000000000003', '95801', NULL, '1', 'live', 'deletion-test: b live role', 'active', false),
  ('958000000000000003', '95802', 'swtest-958a', '1', 'reward', 'deletion-test: c other Discord account', 'active', false),
  ('958000000000000003', '95801', NULL, '1', 'reward', 'deletion-test: e done', 'done', false),
  ('958000000000000003', '95803', 'swtest-958c', '1', 'reward', 'deletion-test: f somebody else', 'active', false),
  ('958000000000000003', '95802', NULL, '2', 'live', 'deletion-test: g other Discord account, live role', 'active', false),
  ('958000000000000003', '95802', NULL, '1', 'workflow', 'deletion-test: h other Discord account, done', 'done', false);
INSERT INTO public.discord_role_grants (guild_id, twitch_user_id, role_id, source, source_key, state, give_before)
  VALUES ('958000000000000003', 'swtest-958a', '1', 'reward', 'deletion-test: d waiting', 'waiting', now() + interval '30 days');
INSERT INTO public.discord_role_marks (guild_id, discord_user_id, role_id)
  SELECT '958000000000000003', d, '1' FROM unnest(ARRAY['95801', '95802', '95803']) d;
INSERT INTO public.discord_invite_links (guild_id, code, name, inviter_discord_user_id) VALUES
  ('958000000000000003', 'by-a', 'Made by a', '95801'), ('958000000000000003', 'by-a2', 'Made by a', '95802'),
  ('958000000000000003', 'by-c', 'Made by c', '95803');
INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id)
  SELECT '958000000000000003', 'by-c', d FROM unnest(ARRAY['95801', '95802', '95803']) d;

SELECT throws_ok($$DELETE FROM auth.users WHERE id = '5d800000-0000-4000-8000-0000000000a1'$$, '23503', NULL,
  'the sign-in account cannot go while it has servers: their data would stay behind');

SET LOCAL ROLE service_role;
SELECT is(public.delete_user_data_by_user_id('5d800000-0000-4000-8000-0000000000a1'), '5d800000-0000-4000-8000-0000000000a1'::uuid,
  'the data is deleted');
RESET ROLE;

SELECT results_eq($$SELECT guild_id FROM public.discord_servers WHERE guild_id LIKE '95800000000000000_'$$, ARRAY['958000000000000003'],
  'both their servers are gone, the other one stays');
SELECT results_eq($$SELECT guild_id FROM public.discord_built_messages WHERE guild_id LIKE '95800000000000000_'$$, ARRAY['958000000000000003'],
  'with what was in them');

SELECT results_eq($$SELECT discord_user_id FROM public.discord_viewer_links WHERE discord_user_id LIKE '9580_'$$, ARRAY['95803'],
  'no link with their Discord or Twitch account is left');
SELECT results_eq($$SELECT discord_user_id FROM public.discord_server_viewers WHERE discord_user_id LIKE '9580_'$$, ARRAY['95803'],
  'and they are a viewer nowhere');
SELECT results_eq($$SELECT substr(source_key, 16), state, twitch_user_id FROM public.discord_role_grants WHERE source_key LIKE 'deletion-test:%' ORDER BY 1$$,
  $$VALUES ('a on', 'take', NULL::text), ('b live role', 'take', NULL), ('c other Discord account', 'take', NULL), ('f somebody else', 'active', 'swtest-958c'),
    ('g other Discord account, live role', 'take', NULL)$$,
  'the roles we gave them are taken back, the rest of their rows is gone');
SELECT is_empty($$SELECT 1 FROM public.discord_role_grants WHERE twitch_user_id = 'swtest-958a'$$, 'no role knows their Twitch account');
SELECT results_eq($$SELECT discord_user_id FROM public.discord_role_marks WHERE discord_user_id LIKE '9580_'$$, ARRAY['95803'], 'no role mark either');
SELECT results_eq($$SELECT code, inviter_discord_user_id FROM public.discord_invite_links WHERE guild_id = '958000000000000003' ORDER BY code$$,
  $$VALUES ('by-a', NULL), ('by-a2', NULL), ('by-c', '95803')$$, 'an invite link they made stays, without them');
SELECT results_eq($$SELECT joined, still_here FROM public.discord_invite_stats('958000000000000003')$$, $$VALUES (3::bigint, 3::bigint)$$,
  'their joins still count');
SELECT is_empty($$SELECT 1 FROM public.discord_invite_joins WHERE discord_user_id IN ('95801', '95802')$$, 'without them');
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '5d800000-0000-4000-8000-0000000000a1'$$, 'now the sign-in account can go');

-- Somebody whose profile is gone already, but who still has a server.
DELETE FROM public.integrations_twitch WHERE user_id = '5d800000-0000-4000-8000-0000000000b1';
DELETE FROM public.integrations WHERE user_id = '5d800000-0000-4000-8000-0000000000b1';
DELETE FROM public.users WHERE id = '5d800000-0000-4000-8000-0000000000b1';
SELECT is(public.delete_user_data_by_user_id('5d800000-0000-4000-8000-0000000000b1'), NULL, 'without a profile there is nothing to report');
SELECT is_empty($$SELECT 1 FROM public.discord_servers WHERE guild_id = '958000000000000003'$$, 'but the server is gone');
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '5d800000-0000-4000-8000-0000000000b1'$$, 'and the account can go');

SELECT * FROM finish();
ROLLBACK;
