-- The limits of streamers' Discord servers (20270228100000, 20270228101800):
-- the database holds them for the service role too, also for rows that move
-- between servers, and never for StreamWizard's own server, which has no
-- discord_servers row.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(52);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d000000-0000-4000-8000-0000000000a1', 'discord-limits-a@test.local', '{"provider":"email"}', '{}'),
  ('5d000000-0000-4000-8000-0000000000b1', 'discord-limits-b@test.local', '{"provider":"email"}', '{}');

-- The product and the free row -----------------------------------------------

SELECT results_eq(
  $$SELECT p.id, p.product_id, p.name, p.stripe_price_id, p.is_active FROM public.plans p WHERE p.product_id = 'discord_bot'$$,
  $$VALUES ('discord_bot_invite', 'discord_bot', 'Invited', NULL::text, true)$$, 'one plan, without a price');
SELECT is(
  to_jsonb(l) - ARRAY['updated_at'],
  '{"id": "free", "plan_id": null, "max_servers": 3, "max_alert_targets": 5, "max_clip_rules": 1, "max_reward_roles": 2,
    "max_ticket_panels": 3, "max_voice_hubs": 2, "max_messages": 10, "max_message_schedules": 5, "max_stat_channels": 3,
    "max_commands": 10, "max_invite_extras": 10}'::jsonb, 'without limits of their own, somebody gets the free row')
FROM public.discord_limits_for_user('5d000000-0000-4000-8000-0000000000a1') l;

-- A plan with limits of its own for the other user.
INSERT INTO public.products (id, name) VALUES ('discord_limits_test', 'Discord limits test');
INSERT INTO public.plans (id, product_id, name) VALUES ('discord_limits_test_small', 'discord_limits_test', 'Small');
INSERT INTO public.discord_plan_limits (id, plan_id, max_servers, max_alert_targets, max_clip_rules, max_reward_roles,
    max_ticket_panels, max_voice_hubs, max_messages, max_message_schedules, max_stat_channels, max_commands, max_invite_extras)
  VALUES ('discord_limits_test_small', 'discord_limits_test_small', 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('5d000000-0000-4000-8000-0000000000b1', 'discord_limits_test_small', 'active');
SELECT is((public.discord_limits_for_user('5d000000-0000-4000-8000-0000000000b1')).id, 'discord_limits_test_small',
  'a plan with its own row comes before the free row');

SET LOCAL ROLE service_role;

-- Servers per account --------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id)
  SELECT '95000000000000000' || n, '5d000000-0000-4000-8000-0000000000a1', 'Server ' || n, '9599' FROM generate_series(1, 3) n$$,
  'three servers fit');
SELECT throws_ok($$INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id)
  VALUES ('950000000000000004', '5d000000-0000-4000-8000-0000000000a1', 'Server 4', '9599')$$,
  '23514', 'discord limit reached: max_servers', 'the fourth is refused');
SELECT lives_ok($$INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id, removed_at)
  VALUES ('950000000000000004', '5d000000-0000-4000-8000-0000000000a1', 'Server 4', '9599', now())$$,
  'a server the bot left does not count');
SELECT throws_ok($$UPDATE public.discord_servers SET removed_at = NULL WHERE guild_id = '950000000000000004'$$,
  '23514', 'discord limit reached: max_servers', 'and cannot come back while the others are there');
SELECT lives_ok($$UPDATE public.discord_servers SET name = 'New name', removed_at = NULL, access_lost_at = now()
  WHERE guild_id = '950000000000000001'$$, 'a server that already counts can change at the limit');
SELECT lives_ok($$INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id)
  VALUES ('950000000000000001', '5d000000-0000-4000-8000-0000000000a1', 'Again', '9599')
  ON CONFLICT (guild_id) DO UPDATE SET name = EXCLUDED.name$$, 'and can be written again');
SELECT lives_ok($$INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id)
  VALUES ('960000000000000001', '5d000000-0000-4000-8000-0000000000b1', 'Other', '9699')$$, 'somebody else has their own count');
SELECT throws_ok($$UPDATE public.discord_servers SET user_id = '5d000000-0000-4000-8000-0000000000a1'
  WHERE guild_id = '960000000000000001'$$, '23514', 'discord limit reached: max_servers', 'a server moved to somebody at the limit is refused');
UPDATE public.discord_servers SET access_lost_at = now() WHERE guild_id = '960000000000000001';
SELECT throws_ok($$SELECT public.link_discord_server('960000000000000001', '5d000000-0000-4000-8000-0000000000a1', 'Taken over', '9599')$$,
  '23514', 'discord limit reached: max_servers', 'and one they take over is refused before anybody is asked to delete its files');
UPDATE public.discord_servers SET access_lost_at = NULL WHERE guild_id = '960000000000000001';

-- Rows per server --------------------------------------------------------------
-- pg_temp.add_rows() adds rows of one kind to one server.

RESET ROLE;
CREATE FUNCTION pg_temp.add_rows(p_table text, p_guild text, p_count integer DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  FOR i IN 1..p_count LOOP
    EXECUTE CASE p_table
      WHEN 'discord_alert_targets' THEN
        'INSERT INTO public.discord_alert_targets (guild_id, broadcaster_id, broadcaster_login, broadcaster_name, channel_id)
         VALUES ($1, left(gen_random_uuid()::text, 30), ''x'', ''X'', ''1'')'
      WHEN 'discord_clip_rules' THEN 'INSERT INTO public.discord_clip_rules (guild_id, channel_id) VALUES ($1, ''1'')'
      WHEN 'discord_role_rules' THEN
        'INSERT INTO public.discord_role_rules (guild_id, kind, reward_id, role_id)
         VALUES ($1, ''reward'', gen_random_uuid()::text, ''1'')'
      WHEN 'discord_ticket_panels' THEN 'INSERT INTO public.discord_ticket_panels (guild_id, name, panel) VALUES ($1, gen_random_uuid()::text, ''{}'')'
      WHEN 'discord_ticket_categories' THEN
        'INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ($1, left(md5(random()::text), 32), ''Subject'')'
      WHEN 'discord_message_schedules' THEN
        'INSERT INTO public.discord_message_schedules (guild_id, message_id, channel_id, next_run_at)
         SELECT $1, m.id, ''1'', now() FROM public.discord_built_messages m WHERE m.guild_id = $1 LIMIT 1'
      WHEN 'discord_stat_channels' THEN
        'INSERT INTO public.discord_stat_channels (guild_id, channel_id, kind, template)
         VALUES ($1, (random() * 1e15)::bigint::text, ''members'', ''{value}'')'
      WHEN 'discord_built_messages' THEN 'INSERT INTO public.discord_built_messages (guild_id, name, draft) VALUES ($1, ''Message'', ''[]'')'
      WHEN 'discord_invite_extras' THEN
        'WITH made AS (INSERT INTO public.discord_invite_links (guild_id, code) VALUES ($1, gen_random_uuid()::text) RETURNING guild_id, code)
         INSERT INTO public.discord_invite_extras (guild_id, code, role_id) SELECT guild_id, code, ''1'' FROM made'
      WHEN 'discord_voice_hubs' THEN
        'INSERT INTO public.discord_voice_hubs (guild_id, lobby_channel_id, category_id)
         VALUES ($1, (random() * 1e15)::bigint::text, ''1'')'
    END USING p_guild;
  END LOOP;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

CREATE TEMP TABLE kinds (place integer, name text, limit_name text, allowed integer) ON COMMIT DROP;
INSERT INTO kinds VALUES
  (1, 'discord_built_messages', 'max_messages', 10),
  (2, 'discord_alert_targets', 'max_alert_targets', 5),
  (3, 'discord_clip_rules', 'max_clip_rules', 1),
  (4, 'discord_role_rules', 'max_reward_roles', 2),
  (5, 'discord_ticket_panels', 'max_ticket_panels', 3),
  (6, 'discord_message_schedules', 'max_message_schedules', 5),
  (7, 'discord_stat_channels', 'max_stat_channels', 3),
  (8, 'discord_voice_hubs', 'max_voice_hubs', 2),
  (9, 'discord_ticket_categories', 'ticket_subjects', 25),
  (10, 'discord_invite_extras', 'max_invite_extras', 10);
GRANT SELECT ON kinds TO service_role;
SET LOCAL ROLE service_role;

SELECT lives_ok(format('SELECT pg_temp.add_rows(%L, %L, %s)', name, '950000000000000001', allowed), name || ': up to the limit')
FROM kinds ORDER BY place;
SELECT throws_ok(format('SELECT pg_temp.add_rows(%L, %L)', name, '950000000000000001'),
  '23514', 'discord limit reached: ' || limit_name, name || ': one more is refused')
FROM kinds ORDER BY place;

-- The next insert waits for this transaction, so two at once can't both be the last one.
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM kinds k WHERE EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1
      AND (l.classid::bigint << 32 | l.objid::bigint) = hashtextextended(k.limit_name || ':950000000000000001', 0))),
  10, 'every kind takes a lock for its server');
SELECT ok(EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1
      AND (l.classid::bigint << 32 | l.objid::bigint) = hashtextextended('max_servers:5d000000-0000-4000-8000-0000000000a1', 0)),
  'and a new server takes one for its account');
SET LOCAL ROLE service_role;

SELECT lives_ok($$SELECT pg_temp.add_rows('discord_clip_rules', '950000000000000002')$$, 'another server has its own count');
SELECT throws_ok($$UPDATE public.discord_clip_rules SET guild_id = '950000000000000001' WHERE guild_id = '950000000000000002'$$,
  '23514', 'discord limit reached: max_clip_rules', 'a row moved into a full server is refused');
SELECT lives_ok($$UPDATE public.discord_clip_rules SET guild_id = guild_id, min_views = 5 WHERE guild_id = '950000000000000001'$$,
  'a row that already counts can change at the limit');

SELECT lives_ok($$INSERT INTO public.discord_alert_targets (guild_id, broadcaster_id, broadcaster_login, broadcaster_name, channel_id, is_own)
  VALUES ('950000000000000001', 'own', 'own', 'Own', '1', true)$$, 'the own channel comes on top of the limit');
SELECT throws_ok($$UPDATE public.discord_alert_targets SET is_own = false WHERE broadcaster_id = 'own'$$,
  '23514', 'discord limit reached: max_alert_targets', 'and counts as soon as it is somebody else''s');
SELECT lives_ok($$INSERT INTO public.discord_role_rules (guild_id, kind, role_id) VALUES ('950000000000000001', 'follower', '1')$$,
  'a follower role does not count as a reward role');

-- What a ticket can be about: Discord fits 25, whatever the plan.
SELECT lives_ok($$SELECT pg_temp.add_rows('discord_ticket_categories', '960000000000000001', 25)$$, 'subjects do not depend on the plan');
SELECT lives_ok($$INSERT INTO public.discord_ticket_categories (guild_id, slug, name, archived_at)
  VALUES ('950000000000000001', 'old', 'Old', now())$$, 'a subject that was taken away does not count');
SELECT throws_ok($$UPDATE public.discord_ticket_categories SET archived_at = NULL WHERE slug = 'old'$$,
  '23514', 'discord limit reached: ticket_subjects', 'and cannot come back when the list is full');

-- What a link does for who joins through it, for as long as the link works.
SELECT lives_ok($$UPDATE public.discord_invite_extras SET welcome_text = 'Hi' WHERE guild_id = '950000000000000001'$$,
  'what a link does can change at the limit');
SELECT lives_ok($$UPDATE public.discord_invite_links l SET gone_at = now() WHERE l.guild_id = '950000000000000001'
    AND l.code = (SELECT min(e.code) FROM public.discord_invite_extras e WHERE e.guild_id = l.guild_id);
  SELECT pg_temp.add_rows('discord_invite_extras', '950000000000000001')$$, 'a link that is gone makes room for another one');
SELECT lives_ok($$UPDATE public.discord_invite_links SET gone_at = NULL WHERE guild_id = '950000000000000001'$$,
  'and is never refused when it turns out to be there');

-- A server has one panel of each name.
SELECT lives_ok($$INSERT INTO public.discord_ticket_panels (guild_id, name, panel)
  VALUES ('950000000000000002', 'Main panel', '{}'), ('950000000000000003', 'Main panel', '{}')$$, 'two servers can have a panel with the same name');
SELECT throws_ok($$INSERT INTO public.discord_ticket_panels (guild_id, name, panel) VALUES ('950000000000000002', ' main Panel ', '{}')$$,
  '23505', NULL, 'one server cannot');
SELECT throws_ok($$UPDATE public.discord_ticket_panels SET name = 'Main panel' WHERE guild_id = '950000000000000001'$$,
  '23505', NULL, 'also not after a new name');

-- StreamWizard's own server has no discord_servers row.
SELECT lives_ok($$SELECT pg_temp.add_rows('discord_built_messages', '970000000000000001', 25)$$, 'our own server can have any number of messages');
SELECT lives_ok($$SELECT pg_temp.add_rows('discord_voice_hubs', '970000000000000001', 10)$$, 'and of voice hubs');
SELECT lives_ok($$SELECT pg_temp.add_rows('discord_ticket_categories', '970000000000000001', 26)$$, 'and of ticket subjects');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
