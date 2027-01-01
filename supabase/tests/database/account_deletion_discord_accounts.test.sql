-- Account deletion for somebody with two Discord accounts (20270228103000): the
-- one on their profile and the one linked to their Twitch account. Both are in
-- every column that can hold a Discord account, and afterwards the whole
-- database is searched for them.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(20);

-- a deletes their account, b stays. ...01 is on a's profile, ...02 is linked to
-- a's Twitch account, ...03 is somebody else.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d810000-0000-4000-8000-0000000000a1', 'discord-two-a@test.local', '{"provider":"twitch"}', '{"provider_id":"swtest-981a","nickname":"two_a"}'),
  ('5d810000-0000-4000-8000-0000000000b1', 'discord-two-b@test.local', '{"provider":"twitch"}', '{"provider_id":"swtest-981b","nickname":"two_b"}');
SELECT is(public.discord_accounts_of_user('5d810000-0000-4000-8000-0000000000a1'), '{}'::text[], 'nobody has a Discord account to begin with');
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
  VALUES ('5d810000-0000-4000-8000-0000000000a1', '981000000000000001', 'two_a');
SELECT count(public.link_discord_viewer(d, t, 'viewer', 'Viewer')) FROM (VALUES
  ('981000000000000001', 'swtest-981x'), ('981000000000000002', 'swtest-981a'), ('981000000000000003', 'swtest-981c')) s(d, t) \gset ignored_

SELECT is(public.discord_accounts_of_user('5d810000-0000-4000-8000-0000000000a1'), ARRAY['981000000000000001', '981000000000000002'],
  'the one on the profile and the one linked to the Twitch account');
SELECT is(public.discord_accounts_of_user('5d810000-0000-4000-8000-0000000000b1'), '{}'::text[], 'and nobody else''s');
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
  VALUES ('5d810000-0000-4000-8000-0000000000b1', '981000000000000002', 'two_b');
SELECT is(public.discord_accounts_of_user('5d810000-0000-4000-8000-0000000000a1'), ARRAY['981000000000000001'],
  'one that is on another account''s profile belongs to that account');
DELETE FROM public.integrations_discord WHERE user_id = '5d810000-0000-4000-8000-0000000000b1';
SELECT ok(NOT has_function_privilege('authenticated', 'public.discord_accounts_of_user(uuid)', 'EXECUTE'), 'only our own servers can ask');

-- Our own Discord server is ...81. b has a server for each person who added the bot.
CREATE TEMP TABLE people AS SELECT n, '98100000000000000' || n AS id, 'Person ' || n AS name FROM generate_series(1, 3) n;
SELECT count(public.link_discord_server('98100000000000001' || n, '5d810000-0000-4000-8000-0000000000b1', 'Server', id)) FROM people \gset ignored_

INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('981000000000000081', 'twoaccounts', 'General');
-- Ticket n is opened by person n; in ticket 10 + n they did everything else.
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_name, subject, description, category)
  SELECT ('5d810000-0000-4000-8000-00000000000' || n)::uuid, '981000000000000081', n, '98100000000000010' || n, id, name, 'Subject of ' || id, 'Text of ' || id, 'twoaccounts' FROM people;
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_name, subject, description, category,
    claimed_by_discord_user_id, claimed_by_name, closed_by_discord_user_id, closed_by_name, close_requested_by, created_by_discord_user_id)
  SELECT ('5d810000-0000-4000-8000-00000000001' || n)::uuid, '981000000000000081', 10 + n, '98100000000000011' || n, '981000000000000009', 'Member', 'Help', 'Text', 'twoaccounts',
    id, name, id, name, id, id FROM people;
INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, author_is_bot, content, attachments, created_at)
  SELECT ('5d810000-0000-4000-8000-00000000001' || n)::uuid, 'two-post-' || n, id, name, false, 'Written by ' || id, '[{"name":"post.png"}]'::jsonb, now() FROM people
  UNION ALL
  SELECT ('5d810000-0000-4000-8000-00000000000' || n)::uuid, 'two-card-' || n, '981000000000000080', 'Bot', true, '<@' || id || '>', '[{"name":"form.png"}]'::jsonb, now() FROM people;
INSERT INTO public.discord_ticket_answers (ticket_id, label, value)
  SELECT ('5d810000-0000-4000-8000-00000000000' || n)::uuid, 'Question', 'Answer of ' || id FROM people;
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, target_discord_id, target_name, detail)
  SELECT ('5d810000-0000-4000-8000-00000000000' || n)::uuid, 'feedback_submitted', id, name, id, name, jsonb_build_object('rating', 4, 'comment', 'Comment of ' || id) FROM people;
INSERT INTO public.discord_ticket_members (ticket_id, discord_user_id, name, added_by_discord_user_id)
  SELECT ('5d810000-0000-4000-8000-00000000001' || n)::uuid, id, name, '981000000000000009' FROM people
  UNION ALL
  SELECT ('5d810000-0000-4000-8000-00000000001' || n)::uuid, '981000000000000009', 'Member', id FROM people;

INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) SELECT '981000000000000081', id, n FROM people;
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date) SELECT '981000000000000081', id, current_date FROM people;
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) SELECT '981000000000000081', id, '1' FROM people;
INSERT INTO public.discord_activity_opt_outs (guild_id, user_id) SELECT '981000000000000081', id FROM people;
INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day) SELECT '981000000000000011', id, 5, 3 FROM people;
INSERT INTO public.discord_live_roles (discord_user_id, broadcaster_id, role_id) SELECT id, 'swtest-981a', '1' FROM people;
INSERT INTO public.discord_settings_audit (guild_id, section, changed_by_discord_id) SELECT '981000000000000081', 'welcome', id FROM people;
INSERT INTO public.discord_voice_rename_blocks (guild_id, discord_user_id, username, blocked_by_discord_user_id, blocked_by_username)
  SELECT '981000000000000081', id, name, '981000000000000009', 'Member' FROM people
  UNION ALL
  SELECT '981000000000000081', '98100000000000002' || n, 'Blocked by ' || n, id, name FROM people;
INSERT INTO public.discord_voice_hubs (id, guild_id, lobby_channel_id) VALUES ('5d810000-0000-4000-8000-0000000000c1', '981000000000000081', '1');
-- The third person keeps the other two out of their voice channel.
INSERT INTO public.discord_voice_channels (channel_id, guild_id, owner_discord_user_id, banned_user_ids)
  SELECT '98100000000000020' || n, '981000000000000081', id,
    CASE WHEN n = 3 THEN ARRAY['981000000000000001', '981000000000000009', '981000000000000002'] ELSE '{}' END FROM people;
INSERT INTO public.discord_voice_owner_prefs (hub_id, guild_id, discord_user_id, banned_user_ids)
  SELECT '5d810000-0000-4000-8000-0000000000c1', '981000000000000081', id,
    CASE WHEN n = 3 THEN ARRAY['981000000000000001', '981000000000000009', '981000000000000002'] ELSE '{}' END FROM people;
INSERT INTO public.platform_events (event_type, payload)
  SELECT e.type, jsonb_build_object('discord_user_id', id) || e.payload FROM people, (VALUES
    ('message.deleted', '{"content":"What they said"}'::jsonb),
    ('ticket.created', '{"subject":"What they asked"}'),
    ('ticket.updated', '{"change":"renamed","from":"What they asked","to":"Something else"}')) e(type, payload);

-- b's workflow ran for each of them: a run keeps what set it off.
INSERT INTO public.workflows (id, user_id, name) VALUES ('5d810000-0000-4000-8000-0000000000d1', '5d810000-0000-4000-8000-0000000000b1', 'Say hello');
INSERT INTO public.workflow_runs (id, workflow_id, user_id, version, trigger_event)
  SELECT gen_random_uuid(), '5d810000-0000-4000-8000-0000000000d1', '5d810000-0000-4000-8000-0000000000b1', 1,
    jsonb_build_object('type', 'discord.member_joined', 'data', jsonb_build_object('member', jsonb_build_object('id', id, 'name', name))) FROM people;

INSERT INTO public.discord_server_viewers (guild_id, discord_user_id) SELECT '981000000000000011', id FROM people;
INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, source_key, state, already_had)
  SELECT '981000000000000011', id, '1', 'workflow', 'two-test:' || state || n, state, false FROM people, unnest(ARRAY['active', 'done']) state;
INSERT INTO public.discord_role_marks (guild_id, discord_user_id, role_id) SELECT '981000000000000011', id, '1' FROM people;
INSERT INTO public.viewer_queues (user_id) SELECT user_id FROM public.discord_servers WHERE guild_id = '981000000000000011';
INSERT INTO public.viewer_queue_entries (user_id, discord_user_id, guild_id, name) SELECT user_id, id, guild_id, 'In the queue' FROM people, public.discord_servers WHERE guild_id = '981000000000000011';
INSERT INTO public.discord_invite_links (guild_id, code, inviter_discord_user_id) SELECT '981000000000000011', 'two-' || n, id FROM people;
INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id) SELECT '981000000000000011', 'two-3', id FROM people;

-- The search ----------------------------------------------------------------------------

-- The columns that hold a Discord account by their name, except where both can't
-- be: one account has one profile, and a ban names one account.
CREATE FUNCTION pg_temp.columns_without(p_ids text[]) RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE
  c record;
  v_found integer;
BEGIN
  FOR c IN
    SELECT a.attrelid::regclass AS tab, a.attname AS col
    FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid
    WHERE t.relnamespace = 'public'::regnamespace AND t.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
      AND a.atttypid IN ('text'::regtype, 'text[]'::regtype)
      AND (a.attname ~ '(discord_user_id|discord_id|user_ids|close_requested_by)$' OR (t.relname LIKE 'discord%' AND a.attname = 'user_id'))
      AND t.relname NOT IN ('integrations_discord', 'banned_accounts')
  LOOP
    EXECUTE format('SELECT count(*) FROM unnest($1) p(person) WHERE EXISTS (SELECT 1 FROM %s t WHERE t.%I::text LIKE ''%%'' || p.person || ''%%'')', c.tab, c.col)
      INTO v_found USING p_ids;
    IF v_found < cardinality(p_ids) THEN RETURN NEXT c.tab || '.' || c.col; END IF;
  END LOOP;
END $$;
-- Every table with a row that has this text anywhere in it.
CREATE FUNCTION pg_temp.tables_with(p_text text) RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE
  v_table regclass;
  v_found boolean;
BEGIN
  FOR v_table IN SELECT oid FROM pg_class WHERE relnamespace IN ('public'::regnamespace, 'auth'::regnamespace) AND relkind = 'r' LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s t WHERE t::text LIKE ''%%'' || $1 || ''%%'')', v_table) INTO v_found USING p_text;
    IF v_found THEN RETURN NEXT v_table::text; END IF;
  END LOOP;
END $$;

SELECT is_empty($$SELECT pg_temp.columns_without(ARRAY['981000000000000001', '981000000000000002'])$$,
  'both are in every column that can hold a Discord account (a new column needs a row in this test)');
CREATE TEMP TABLE before AS SELECT pg_temp.tables_with('981000000000000003') AS name;

SET LOCAL ROLE service_role;
SELECT is(public.delete_user_data_by_user_id('5d810000-0000-4000-8000-0000000000a1'), '5d810000-0000-4000-8000-0000000000a1'::uuid, 'the data is deleted');
RESET ROLE;
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '5d810000-0000-4000-8000-0000000000a1'$$, 'and the sign-in account');

-- Roles that still have to come off, the choice not to be counted, and the
-- event log and other people's workflow runs, which keep who did something
-- until their own period is over.
SELECT set_eq($$SELECT pg_temp.tables_with('981000000000000001')$$,
  ARRAY['discord_role_grants', 'discord_live_roles', 'discord_activity_opt_outs', 'platform_events', 'workflow_runs'], 'the account of their profile is nowhere else');
SELECT set_eq($$SELECT pg_temp.tables_with('981000000000000002')$$,
  ARRAY['discord_role_grants', 'discord_live_roles', 'discord_activity_opt_outs', 'platform_events', 'workflow_runs'], 'and neither is the linked one');
SELECT results_eq($$SELECT DISTINCT state FROM public.discord_role_grants WHERE discord_user_id IN ('981000000000000001', '981000000000000002')$$, ARRAY['take'],
  'the only roles that know them are on their way off');
SELECT is_empty($$SELECT payload FROM public.platform_events WHERE payload->>'discord_user_id' IN ('981000000000000001', '981000000000000002')
    AND payload ?| ARRAY['content', 'subject', 'from', 'to']$$, 'and the event log has nothing they wrote');
SELECT is((SELECT count(*)::integer FROM public.platform_events WHERE payload->>'discord_user_id' = '981000000000000003'
    AND payload ?| ARRAY['content', 'subject', 'from', 'to']), 3, 'what somebody else wrote stays there');
SELECT set_eq($$SELECT pg_temp.tables_with('981000000000000003')$$, 'SELECT name FROM before', 'somebody else is still everywhere they were');

SELECT is((SELECT count(*)::integer FROM public.discord_ticket_messages m JOIN public.discord_tickets t ON t.id = m.ticket_id
    WHERE t.guild_id = '981000000000000081' AND (m.content <> '' OR m.attachments <> '[]')), 2, 'their ticket messages and cards are emptied, not the other two');
SELECT results_eq($$SELECT channel_id, owner_discord_user_id FROM public.discord_voice_channels WHERE guild_id = '981000000000000081' ORDER BY 1$$,
  $$VALUES ('981000000000000201', '981000000000000201'), ('981000000000000202', '981000000000000202'), ('981000000000000203', '981000000000000003')$$,
  'a voice channel of theirs that is open has nobody as its owner');
SELECT results_eq($$SELECT banned_user_ids FROM public.discord_voice_channels WHERE channel_id = '981000000000000203'
    UNION ALL SELECT banned_user_ids FROM public.discord_voice_owner_prefs WHERE discord_user_id = '981000000000000003'$$,
  $$VALUES (ARRAY['981000000000000009']), (ARRAY['981000000000000009'])$$, 'and who else is kept out of a channel stays');

-- The servers they added the bot to, which belong to b.
SELECT results_eq($$SELECT added_by_discord_user_id, access_lost_at IS NOT NULL FROM public.discord_servers WHERE guild_id LIKE '98100000000000001_' ORDER BY guild_id$$,
  $$VALUES (NULL, true), (NULL, true), ('981000000000000003', false)$$, 'have nobody to check for access any more, so access is lost');
SELECT throws_ok($$UPDATE public.discord_servers SET access_lost_at = NULL WHERE guild_id = '981000000000000011'$$, '23514', NULL,
  'which can''t be undone without a person');
SELECT public.link_discord_server('981000000000000011', '5d810000-0000-4000-8000-0000000000b1', 'Server', '981000000000000003') \gset ignored_
SELECT results_eq($$SELECT added_by_discord_user_id, access_lost_at FROM public.discord_servers WHERE guild_id = '981000000000000011'$$,
  $$VALUES ('981000000000000003', NULL::timestamptz)$$, 'b adds the bot again and goes on');

SELECT * FROM finish();
ROLLBACK;
