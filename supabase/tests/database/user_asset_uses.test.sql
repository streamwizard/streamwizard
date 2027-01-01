-- Where a media file is used (20270305110000): every place that can hold its
-- address, only what the user made, and of a workflow only the current version.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

-- A and B use the same two files of A: f1 everywhere, f2 in one overlay.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('ab000000-0000-4000-8000-0000000000a1', 'uses-a@test.local', '{"provider":"email"}', '{}'),
  ('ab000000-0000-4000-8000-0000000000b1', 'uses-b@test.local', '{"provider":"email"}', '{}');
CREATE FUNCTION pg_temp.url(p_id text) RETURNS text LANGUAGE sql AS
  $$SELECT 'https://cdn.test/assets/a/test/ab000000-0000-4000-8000-0000000000' || p_id || '/logo.png'$$;
CREATE FUNCTION pg_temp.uses(p_user text, VARIADIC p_ids text[]) RETURNS TABLE (kind text, name text, guild_id text, files int)
LANGUAGE sql AS $$
  SELECT u.kind, u.name, u.guild_id, cardinality(u.asset_ids)
  FROM public.user_asset_uses(('ab000000-0000-4000-8000-0000000000' || p_user)::uuid,
    ARRAY(SELECT ('ab000000-0000-4000-8000-0000000000' || i)::uuid FROM unnest(p_ids) i)) u
$$;
GRANT EXECUTE ON FUNCTION pg_temp.uses(text, text[]) TO service_role;

INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('ab000000-0000-4000-8000-0000000000c1', 'ab000000-0000-4000-8000-0000000000a1', 'Main', 'uses-main'),
  ('ab000000-0000-4000-8000-0000000000c2', 'ab000000-0000-4000-8000-0000000000a1', 'Empty', 'uses-empty'),
  ('ab000000-0000-4000-8000-0000000000c3', 'ab000000-0000-4000-8000-0000000000a1', 'Fields', 'uses-fields'),
  ('ab000000-0000-4000-8000-0000000000c4', 'ab000000-0000-4000-8000-0000000000b1', 'Of B', 'uses-b');
INSERT INTO public.overlay_items (id, scene_id, config) VALUES
  ('ab000000-0000-4000-8000-0000000000d1', 'ab000000-0000-4000-8000-0000000000c1', jsonb_build_object('src', pg_temp.url('f1'))),
  ('ab000000-0000-4000-8000-0000000000d2', 'ab000000-0000-4000-8000-0000000000c1',
    jsonb_build_object('images', jsonb_build_array(pg_temp.url('f1'), pg_temp.url('f2')))),
  ('ab000000-0000-4000-8000-0000000000d3', 'ab000000-0000-4000-8000-0000000000c2', '{}'),
  ('ab000000-0000-4000-8000-0000000000d4', 'ab000000-0000-4000-8000-0000000000c3', '{}'),
  ('ab000000-0000-4000-8000-0000000000d5', 'ab000000-0000-4000-8000-0000000000c4', jsonb_build_object('src', pg_temp.url('f1')));
INSERT INTO public.overlay_widgets (id, user_id, name, html) VALUES
  ('ab000000-0000-4000-8000-0000000000e1', 'ab000000-0000-4000-8000-0000000000a1', 'Badge', '<img src="' || pg_temp.url('f1') || '">'),
  ('ab000000-0000-4000-8000-0000000000e2', 'ab000000-0000-4000-8000-0000000000a1', 'Plain', '<p>hi</p>');
INSERT INTO public.overlay_widget_instances (overlay_item_id, widget_id, user_id, field_values) VALUES
  ('ab000000-0000-4000-8000-0000000000d4', 'ab000000-0000-4000-8000-0000000000e2', 'ab000000-0000-4000-8000-0000000000a1',
    jsonb_build_object('icon', pg_temp.url('f1')));

INSERT INTO public.workflows (id, user_id, name, current_version) VALUES
  ('ab000000-0000-4000-8000-000000000011', 'ab000000-0000-4000-8000-0000000000a1', 'Raid sound', 2),
  ('ab000000-0000-4000-8000-000000000012', 'ab000000-0000-4000-8000-0000000000a1', 'No longer', 2);
INSERT INTO public.workflow_revisions (workflow_id, version, definition) VALUES
  ('ab000000-0000-4000-8000-000000000011', 1, '{}'),
  ('ab000000-0000-4000-8000-000000000011', 2, jsonb_build_object('sound', pg_temp.url('f1'))),
  ('ab000000-0000-4000-8000-000000000012', 1, jsonb_build_object('sound', pg_temp.url('f1'))),
  ('ab000000-0000-4000-8000-000000000012', 2, '{}');

INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id) VALUES
  ('990000000000000001', 'ab000000-0000-4000-8000-0000000000a1', 'Server A', '1'),
  ('990000000000000002', 'ab000000-0000-4000-8000-0000000000b1', 'Server B', '1');
INSERT INTO public.discord_built_messages (guild_id, name, draft, published) VALUES
  ('990000000000000001', 'Rules', '{}', jsonb_build_object('image', pg_temp.url('f1'))),
  ('990000000000000002', 'Rules of B', jsonb_build_object('image', pg_temp.url('f1')), NULL);
INSERT INTO public.discord_server_settings (guild_id, welcome_message, leave_message, boost_message, birthday_message)
  VALUES ('990000000000000001', jsonb_build_object('image', pg_temp.url('f1')), jsonb_build_object('image', pg_temp.url('f1')),
    jsonb_build_object('image', pg_temp.url('f1')), jsonb_build_object('image', pg_temp.url('f1')))
  ON CONFLICT (guild_id) DO UPDATE SET welcome_message = excluded.welcome_message, leave_message = excluded.leave_message, boost_message = excluded.boost_message,
    birthday_message = excluded.birthday_message;
INSERT INTO public.discord_ticket_panels (guild_id, name, panel) VALUES
  ('990000000000000001', 'Help', jsonb_build_object('image', pg_temp.url('f1'))),
  ('990000000000000001', 'More help', jsonb_build_object('image', pg_temp.url('f1')));

-- Grants -------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.user_asset_uses(uuid, uuid[])', 'EXECUTE'), 'anon cannot execute it');
SELECT ok(NOT has_function_privilege('authenticated', 'public.user_asset_uses(uuid, uuid[])', 'EXECUTE'),
  'authenticated cannot execute it (it takes any user id)');
SELECT ok(has_function_privilege('service_role', 'public.user_asset_uses(uuid, uuid[])', 'EXECUTE'), 'the service role can');

-- What it finds --------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*)::int FROM pg_temp.uses('a1', 'f1')), 10, 'every place of A, and nothing of B');
SELECT results_eq($$SELECT name FROM pg_temp.uses('a1', 'f1') WHERE kind = 'overlay' ORDER BY name$$,
  ARRAY['Fields', 'Main'], 'overlays once each, also through the settings of a widget in them');
SELECT results_eq($$SELECT name FROM pg_temp.uses('a1', 'f1') WHERE kind = 'widget'$$, ARRAY['Badge'], 'the code of a widget');
SELECT results_eq($$SELECT name FROM pg_temp.uses('a1', 'f1') WHERE kind = 'workflow'$$,
  ARRAY['Raid sound'], 'a workflow, and not one that only used it before');
SELECT results_eq($$SELECT name, guild_id FROM pg_temp.uses('a1', 'f1') WHERE kind = 'discord_message'$$,
  $$VALUES ('Rules', '990000000000000001')$$, 'a Discord message that was posted');
SELECT results_eq($$SELECT kind, guild_id FROM pg_temp.uses('a1', 'f1') WHERE kind IN ('discord_welcome', 'discord_leave', 'discord_boost', 'discord_birthday', 'discord_tickets') ORDER BY kind$$,
  $$VALUES ('discord_birthday', '990000000000000001'), ('discord_boost', '990000000000000001'), ('discord_leave', '990000000000000001'), ('discord_tickets', '990000000000000001'), ('discord_welcome', '990000000000000001')$$,
  'the join, leave, boost and birthday messages, and the tickets once');
SELECT results_eq($$SELECT kind, name, files FROM pg_temp.uses('a1', 'f1', 'f2') WHERE files = 2$$,
  $$VALUES ('overlay', 'Main', 2)$$, 'two files in one overlay are one place');
SELECT results_eq($$SELECT kind, name FROM pg_temp.uses('b1', 'f1') ORDER BY kind$$,
  $$VALUES ('discord_message', 'Rules of B'), ('overlay', 'Of B')$$, 'B only hears of what B made, a draft included');
SELECT is_empty($$SELECT 1 FROM pg_temp.uses('a1', 'f3')$$, 'a file nothing uses');
SELECT is_empty($$SELECT 1 FROM public.user_asset_uses('ab000000-0000-4000-8000-0000000000a1', '{}')$$, 'no files, no places');
SELECT is_empty($$SELECT 1 FROM public.user_asset_uses(NULL, ARRAY['ab000000-0000-4000-8000-0000000000f1'::uuid])$$, 'no user, no places');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
