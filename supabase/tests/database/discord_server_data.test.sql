-- delete_discord_server_data() leaves nothing of a streamer's server behind
-- (20270228102100). Every table with a guild column has to be covered, also the
-- ones made later: point the column at discord_servers with ON DELETE CASCADE,
-- or add a line to the function. Then add a row to pg_temp.fill_server() below.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(16);

-- A block has to outlive the server's data. Nothing else may be in here.
CREATE TEMP TABLE kept_on_purpose (name text) ON COMMIT DROP;
INSERT INTO kept_on_purpose VALUES ('discord_blocked_servers');

-- Every table with a guild column, and whether the function empties it.
CREATE TEMP VIEW guild_tables AS
SELECT c.relname::text AS name, a.attname::text AS guild_column,
  EXISTS (
    SELECT 1 FROM pg_constraint k
    WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'public.discord_servers'::regclass
      AND k.confdeltype = 'c' AND k.conkey = ARRAY[a.attnum]
  ) OR (
    SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.delete_discord_server_data(text, boolean)'::regprocedure
  ) ~ format('\mDELETE FROM public\.%s WHERE %s = p_guild_id;', c.relname, a.attname) AS covered
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attname LIKE '%guild%id'
WHERE c.relkind IN ('r', 'p');

SELECT is_empty(
  'SELECT name FROM guild_tables WHERE NOT covered AND name NOT IN (SELECT name FROM kept_on_purpose)',
  'every table with a guild column is emptied');
SELECT is_empty(
  $$SELECT c.oid::regclass::text FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attname LIKE '%guild%'
    WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_'
      AND (n.nspname <> 'public' OR a.attname NOT LIKE '%guild%id')$$,
  'no table hides a guild under another name or in another schema');

CREATE TABLE public.guild_table_somebody_forgot (id integer, guild_id text);
SELECT set_eq(
  'SELECT name FROM guild_tables WHERE NOT covered AND name NOT IN (SELECT name FROM kept_on_purpose)',
  ARRAY['guild_table_somebody_forgot'], 'a new table that is not covered is found');
DROP TABLE public.guild_table_somebody_forgot;

-- One row in every table, for two servers ---------------------------------------

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d100000-0000-4000-8000-0000000000a1', 'discord-data@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.workflows (id, user_id, name)
  VALUES ('5d100000-0000-4000-8000-0000000000f1', '5d100000-0000-4000-8000-0000000000a1', 'Discord data test');
INSERT INTO public.discord_viewer_links (discord_user_id, twitch_user_id, twitch_login, twitch_display_name)
  VALUES ('9510', 'swtest-9510', 'viewer', 'Viewer');

CREATE FUNCTION pg_temp.fill_server(g text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  -- The older tables, which only know the guild id.
  INSERT INTO public.discord_guild_settings (guild_id) VALUES (g);
  INSERT INTO public.discord_log_event_settings (guild_id, event_type, enabled) VALUES (g, 'message.deleted', true);
  INSERT INTO public.discord_command_permissions (guild_id, command_name, role_id) VALUES (g, 'rank', '1');
  INSERT INTO public.discord_settings_audit (guild_id, section) VALUES (g, 'tickets');
  INSERT INTO public.discord_announcements (guild_id, draft) VALUES (g, '{}');
  INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) VALUES (g, '9511', 1);
  INSERT INTO public.discord_activity_settings (guild_id) VALUES (g);
  INSERT INTO public.discord_activity_ignored_channels (guild_id, channel_id) VALUES (g, '1');
  INSERT INTO public.discord_activity_opt_outs (guild_id, user_id) VALUES (g, '9512');
  INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date) VALUES (g, '9511', '2026-01-01');
  INSERT INTO public.discord_voice_settings (guild_id) VALUES (g);
  INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) VALUES (g, '9511', '1');
  INSERT INTO public.discord_voice_rename_blocks (guild_id, discord_user_id, username, blocked_by_discord_user_id, blocked_by_username)
    VALUES (g, '9511', 'a', '9512', 'b');
  INSERT INTO public.discord_voice_hubs (guild_id, lobby_channel_id) VALUES (g, '1') RETURNING id INTO v_id;
  INSERT INTO public.discord_voice_channels (guild_id, channel_id, hub_id, owner_discord_user_id) VALUES (g, right(g, 9), v_id, '9511');
  INSERT INTO public.discord_voice_owner_prefs (guild_id, hub_id, discord_user_id) VALUES (g, v_id, '9511');

  -- A ticket holds on to its category and product, and brings its own rows.
  INSERT INTO public.discord_ticket_settings (guild_id) VALUES (g) ON CONFLICT (guild_id) DO NOTHING;
  INSERT INTO public.discord_ticket_tags (guild_id, name, content) VALUES (g, 'faq', 'Text');
  INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES (g, 'help', 'Help')
    ON CONFLICT (guild_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_id;
  INSERT INTO public.discord_ticket_form_fields (category_id, kind, label) VALUES (v_id, 'text', 'Question');
  INSERT INTO public.discord_ticket_products (guild_id, slug, label) VALUES (g, 'app', 'App') ON CONFLICT DO NOTHING;
  INSERT INTO public.discord_tickets (guild_id, ticket_number, channel_id, opener_discord_user_id, subject, description, category, product)
    VALUES (g, 1, right(g, 9), '9511', 'Subject', 'Text', 'help', 'app') RETURNING id INTO v_id;
  INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_name, content, created_at)
    VALUES (v_id, right(g, 9), 'Viewer', 'Hello', now());

  -- The tables that belong to a discord_servers row.
  INSERT INTO public.discord_analytics_channels (guild_id, channel_id, counted) VALUES (g, '1', true);
  INSERT INTO public.discord_analytics_hours (guild_id, hour_at) VALUES (g, now());
  INSERT INTO public.discord_analytics_days (guild_id, day) VALUES (g, '2026-01-01');
  INSERT INTO public.discord_analytics_emoji_days (guild_id, day, emoji) VALUES (g, '2027-01-01', '👍');
  INSERT INTO public.discord_analytics_history (guild_id, from_at, until_at) VALUES (g, now(), now());
  INSERT INTO public.discord_analytics_channel_days (guild_id, day, channel_id) VALUES (g, '2026-01-01', '1');
  INSERT INTO public.discord_analytics_streams (guild_id, stream_id, started_at, ended_at) VALUES (g, '1', now(), now());
  INSERT INTO public.discord_server_problems (guild_id, feature, code) VALUES (g, 'alerts', 'missing_access');
  INSERT INTO public.discord_alert_targets (guild_id, broadcaster_id, broadcaster_login, broadcaster_name, channel_id)
    VALUES (g, '1', 'a', 'A', '1') RETURNING id INTO v_id;
  INSERT INTO public.discord_alert_posts (guild_id, target_id, broadcaster_id, stream_id, channel_id, on_end, started_at)
    VALUES (g, v_id, '1', '1', '1', 'keep', now());
  INSERT INTO public.discord_clip_rules (guild_id, channel_id) VALUES (g, '1') RETURNING id INTO v_id;
  INSERT INTO public.discord_clip_posts (guild_id, rule_id, twitch_clip_id, channel_id) VALUES (g, v_id, 'Clip', '1');
  INSERT INTO public.discord_recap_posts (guild_id, stream_id, stream_ids, due_at) VALUES (g, '1', '{1}', now());
  INSERT INTO public.discord_schedule_events (guild_id, twitch_segment_id, starts_at) VALUES (g, '1', now());
  INSERT INTO public.discord_server_viewers (guild_id, discord_user_id) VALUES (g, '9510');
  INSERT INTO public.discord_role_rules (guild_id, kind, role_id) VALUES (g, 'follower', '1') RETURNING id INTO v_id;
  INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, rule_id, source_key, state, already_had)
    VALUES (g, '9510', '1', 'twitch', v_id, 'data-test:' || g, 'active', false);
  INSERT INTO public.discord_role_marks (guild_id, discord_user_id, role_id) VALUES (g, '9510', '1');
  INSERT INTO public.discord_built_messages (guild_id, name, draft) VALUES (g, 'Rules', '{}') RETURNING id INTO v_id;
  INSERT INTO public.discord_message_schedules (guild_id, message_id, channel_id, next_run_at) VALUES (g, v_id, '1', now());
  INSERT INTO public.discord_stat_channels (guild_id, channel_id, kind, template) VALUES (g, right(g, 9), 'members', '{value}');
  INSERT INTO public.discord_ticket_panels (guild_id, name, panel) VALUES (g, 'Panel', '{}');
  INSERT INTO public.discord_invite_links (guild_id, code) VALUES (g, 'abc');
  INSERT INTO public.discord_invite_extras (guild_id, code, role_id) VALUES (g, 'abc', '1');
  INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id) VALUES (g, 'abc', '9511');
  INSERT INTO public.discord_invite_crowds (guild_id, code, crowd_at, people) VALUES (g, 'abc', now(), 2);
  INSERT INTO public.discord_workflow_messages (guild_id, channel_id, message_id, workflow_id, user_id)
    VALUES (g, right(g, 9), '1', '5d100000-0000-4000-8000-0000000000f1', '5d100000-0000-4000-8000-0000000000a1');
  INSERT INTO public.discord_queue_cards (guild_id, channel_id, message_id) VALUES (g, '1', '1');
  INSERT INTO public.viewer_queues (user_id) VALUES ('5d100000-0000-4000-8000-0000000000a1') ON CONFLICT DO NOTHING;
  INSERT INTO public.viewer_queue_entries (user_id, discord_user_id, guild_id, name) VALUES ('5d100000-0000-4000-8000-0000000000a1', right(g, 9), g, 'x');
  INSERT INTO public.discord_blocked_servers (guild_id, reason) VALUES (g, 'Test');
END $$;

SELECT is(public.link_discord_server(g, '5d100000-0000-4000-8000-0000000000a1', 'Server', '9599'), 'linked', 'linked ' || g)
FROM (VALUES ('951000000000000001'), ('951000000000000002')) s(g);
INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id, removed_at, access_lost_at) VALUES
  ('951000000000000011', '5d100000-0000-4000-8000-0000000000a1', 'Left', '9599', now(), NULL),
  ('951000000000000012', '5d100000-0000-4000-8000-0000000000a1', 'No access', '9599', NULL, now());
SELECT pg_temp.fill_server('951000000000000001');
SELECT pg_temp.fill_server('951000000000000002');

CREATE FUNCTION pg_temp.rows_of(g text) RETURNS TABLE (name text, n bigint) LANGUAGE plpgsql AS $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT DISTINCT v.name, v.guild_column FROM guild_tables v ORDER BY v.name LOOP
    name := t.name;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = $1', t.name, t.guild_column) INTO n USING g;
    RETURN NEXT;
  END LOOP;
END $$;

SELECT is_empty($$SELECT name FROM pg_temp.rows_of('951000000000000001') WHERE n = 0$$,
  'this test has a row in every table with a guild column');
CREATE TEMP TABLE other_server ON COMMIT DROP AS SELECT * FROM pg_temp.rows_of('951000000000000002');

-- Deleting one of them ------------------------------------------------------------

-- The clean-up found it a while ago, and its owner added the bot again since.
SELECT ok(NOT public.delete_discord_server_data('951000000000000001', true), 'a server that is back is left alone when only a gone one may go');
SELECT results_eq($$SELECT * FROM pg_temp.rows_of('951000000000000001')$$, 'SELECT * FROM other_server', 'with everything in it');
SET LOCAL ROLE service_role;
SELECT ok(public.delete_discord_server_data('951000000000000001'), 'the data of one server is deleted');
RESET ROLE;

SELECT results_eq($$SELECT name FROM pg_temp.rows_of('951000000000000001') WHERE n > 0$$,
  'SELECT name FROM kept_on_purpose', 'nothing of it is left but the block');
SELECT results_eq($$SELECT * FROM pg_temp.rows_of('951000000000000002')$$, 'SELECT * FROM other_server',
  'the other server keeps everything');
SELECT is((SELECT count(*)::integer FROM public.discord_ticket_messages WHERE message_id IN ('000000001', '000000002')),
  1, 'a ticket takes its messages along');

SELECT is((SELECT array_agg(public.delete_discord_server_data(s.guild_id, true)) FROM public.discord_servers s
    WHERE s.guild_id LIKE '95100000000000001_'), '{true,true}', 'one the bot has left goes, and one its owner lost access to');

-- StreamWizard's own server has no discord_servers row.
INSERT INTO public.discord_guild_settings (guild_id) VALUES ('951000000000000003');
SELECT throws_ok($$SELECT public.delete_discord_server_data('951000000000000003')$$, 'P0002', NULL,
  'a server without a discord_servers row is refused');
SELECT is((SELECT count(*)::integer FROM public.discord_guild_settings WHERE guild_id = '951000000000000003'), 1,
  'and keeps its rows');
SELECT throws_ok($$SELECT public.delete_discord_server_data('951000000000000001')$$, 'P0002', NULL, 'and so is one that is gone');

SELECT * FROM finish();
ROLLBACK;
