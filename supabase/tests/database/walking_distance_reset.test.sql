-- The walking distance starts at 0 with the next stream: placing the walking
-- stats widget on an overlay writes its reset rule, and the rule follows the
-- widget's "Reset distance" setting (20270224120000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('84100000-0000-4000-8000-0000000000a1', 'sw841-a@test.local', '{"provider":"email"}', '{}'),
  ('84100000-0000-4000-8000-0000000000b1', 'sw841-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('84100000-0000-4000-8000-0000000000a2', '84100000-0000-4000-8000-0000000000a1', 'A', 'sw841-a-aaaaaaaaaaaaaaaa'),
  ('84100000-0000-4000-8000-0000000000a3', '84100000-0000-4000-8000-0000000000a1', 'A (Copy)', 'sw841-c-aaaaaaaaaaaaaaaa'),
  ('84100000-0000-4000-8000-0000000000b2', '84100000-0000-4000-8000-0000000000b1', 'B', 'sw841-b-bbbbbbbbbbbbbbbb');

-- A walk of 4.2 km is saved and the last stream ended an hour ago. The new
-- stream then comes in the way the Twitch webhook handles it, on the service
-- role. Gives the distance after it.
CREATE FUNCTION pg_temp.distance_after_new_stream(p_user uuid) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.user_states (user_id, key, value) VALUES
    (p_user, 'distance', '{"m": 4200, "streamId": "stream-1"}'),
    (p_user, 'sys.stream_ended_at', to_jsonb(now() - interval '1 hour'))
  ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value;
  PERFORM public.reset_stream_states(p_user);
  RETURN (SELECT value ->> 'm' FROM public.user_states WHERE user_id = p_user AND key = 'distance');
END $$;
CREATE FUNCTION pg_temp.rule(p_user uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT reset_policy || ' ' || reset_value || ' ' || reset_grace_seconds
  FROM public.user_state_definitions WHERE user_id = p_user AND key = 'distance';
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.sync_walking_distance_rule()'::regprocedure),
  'the trigger function is security invoker');

-- What the app does, as the streamer --------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"84100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- The library's copy of the template, still on no overlay.
INSERT INTO public.overlay_widgets (id, user_id, name, html, js, extra_css, fields)
SELECT '84100000-0000-4000-8000-0000000000a5', '84100000-0000-4000-8000-0000000000a1', name, html, js, extra_css, fields
FROM public.overlay_widget_templates WHERE slug = 'walking-stats';
INSERT INTO public.overlay_widgets (id, user_id, name, fields) VALUES
  ('84100000-0000-4000-8000-0000000000a6', '84100000-0000-4000-8000-0000000000a1', 'Something else', '{"distance": {"type": "text"}}');
INSERT INTO public.overlay_items (id, scene_id, type, config) VALUES
  ('84100000-0000-4000-8000-0000000000c1', '84100000-0000-4000-8000-0000000000a2', 'custom_widget',
   '{"widget_id": "84100000-0000-4000-8000-0000000000a6", "instance_id": ""}'),
  ('84100000-0000-4000-8000-0000000000c2', '84100000-0000-4000-8000-0000000000a2', 'text_widget', '{}'),
  ('84100000-0000-4000-8000-0000000000c3', '84100000-0000-4000-8000-0000000000a2', 'custom_widget', '{"widget_id": ""}');

SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), NULL, 'other items and widgets write no rule');

-- The editor saves new items with an upsert.
SELECT lives_ok(
  $$INSERT INTO public.overlay_items (id, scene_id, type, config) VALUES
      ('84100000-0000-4000-8000-0000000000c4', '84100000-0000-4000-8000-0000000000a2', 'custom_widget',
       '{"widget_id": "84100000-0000-4000-8000-0000000000a5", "instance_id": ""}')
    ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config$$,
  'the streamer places the walking widget from the library');
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'stream {"m": 0} 900', 'its reset rule comes with it');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT is(pg_temp.distance_after_new_stream('84100000-0000-4000-8000-0000000000a1'), '0', 'the next stream starts at 0');
RESET ROLE;

-- A copy of the overlay, from an account that has no rule (yet).
DELETE FROM public.user_state_definitions WHERE user_id = '84100000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE authenticated;
INSERT INTO public.overlay_items (scene_id, type, config)
SELECT '84100000-0000-4000-8000-0000000000a3', type, config FROM public.overlay_items
WHERE scene_id = '84100000-0000-4000-8000-0000000000a2';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'stream {"m": 0} 900', 'a copy of an overlay writes the rule');

-- The setting ----------------------------------------------------------------------
UPDATE public.overlay_items SET config = config || '{"field_values": {"distanceReset": "keep"}}'
WHERE id = '84100000-0000-4000-8000-0000000000c4';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'stream {"m": 0} 900',
  'with two of them, the one that resets with the stream decides');
UPDATE public.overlay_items SET config = config || '{"field_values": {"distanceReset": "keep"}}'
WHERE scene_id = '84100000-0000-4000-8000-0000000000a3' AND config ->> 'widget_id' = '84100000-0000-4000-8000-0000000000a5';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'never {"m": 0} 900', '"Never (keep counting)" turns the rule off');
RESET ROLE;
SELECT is(pg_temp.distance_after_new_stream('84100000-0000-4000-8000-0000000000a1'), '4200', 'and the distance goes on over streams');
SET LOCAL ROLE authenticated;
UPDATE public.overlay_items SET config = config || '{"field_values": {"distanceReset": "stream"}}'
WHERE id = '84100000-0000-4000-8000-0000000000c4';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'stream {"m": 0} 900', '"When stream goes live" turns it on again');

-- A rule for another moment is the streamer's own.
UPDATE public.user_state_definitions SET reset_policy = 'daily' WHERE key = 'distance';
UPDATE public.overlay_items SET x = 10 WHERE scene_id = '84100000-0000-4000-8000-0000000000a2';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'daily {"m": 0} 900', 'a daily rule is left alone');
RESET ROLE;

-- An import and a template, for another account --------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"84100000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';

-- An import brings its own copy of the code, here one that its author changed.
INSERT INTO public.overlay_widgets (id, user_id, name, js, fields)
SELECT '84100000-0000-4000-8000-0000000000b5', '84100000-0000-4000-8000-0000000000b1', 'Mine', js || '/* changed */', fields
FROM public.overlay_widget_templates WHERE slug = 'walking-stats';

-- The template of the overlay is set to start at 0 on every load.
INSERT INTO public.overlay_items (id, scene_id, type, config)
SELECT '84100000-0000-4000-8000-0000000000d1', '84100000-0000-4000-8000-0000000000b2', i.type,
  i.config || '{"widget_id": "84100000-0000-4000-8000-0000000000b5", "instance_id": ""}'
FROM public.overlay_template_items i JOIN public.overlay_templates t ON t.id = i.template_id AND t.slug = 'walking-stats';
SELECT is((SELECT config #>> '{field_values,distanceReset}' FROM public.overlay_items WHERE id = '84100000-0000-4000-8000-0000000000d1'),
  'load', 'the overlay template has the widget start at 0 on every load');
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000b1'), NULL, 'which needs no rule');
UPDATE public.overlay_items SET config = jsonb_set(config, '{field_values,distanceReset}', '"stream"')
WHERE id = '84100000-0000-4000-8000-0000000000d1';
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000b1'), 'stream {"m": 0} 900', 'until its setting is the stream');

-- Someone else's widget id in an item does nothing for anybody.
DELETE FROM public.user_state_definitions;
INSERT INTO public.overlay_items (scene_id, type, config) VALUES
  ('84100000-0000-4000-8000-0000000000b2', 'custom_widget', '{"widget_id": "84100000-0000-4000-8000-0000000000a5"}');
SELECT is_empty('SELECT 1 FROM public.user_state_definitions', 'another account''s widget writes no rule');
DELETE FROM public.overlay_items;
INSERT INTO public.overlay_items (id, scene_id, type, config) VALUES
  ('84100000-0000-4000-8000-0000000000d2', '84100000-0000-4000-8000-0000000000b2', 'custom_widget',
   '{"widget_id": "84100000-0000-4000-8000-0000000000b5", "field_values": {}}');
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000b1'), 'stream {"m": 0} 900', 'an import writes the rule');
RESET ROLE;
SELECT is(pg_temp.rule('84100000-0000-4000-8000-0000000000a1'), 'daily {"m": 0} 900', 'and only the importer''s');

SET LOCAL ROLE service_role;
SELECT is(pg_temp.distance_after_new_stream('84100000-0000-4000-8000-0000000000b1'), '0', 'the importer''s next stream starts at 0');
SELECT is(
  (SELECT count(*)::int FROM public.user_states WHERE user_id = '84100000-0000-4000-8000-0000000000b1' AND key = 'distance'),
  1, 'the distance itself stays, for the widget to read');
RESET ROLE;

-- The limit on rules never stands in the way of the overlay ----------------------------
DELETE FROM public.user_state_definitions WHERE user_id = '84100000-0000-4000-8000-0000000000b1';
INSERT INTO public.user_state_definitions (user_id, key)
SELECT '84100000-0000-4000-8000-0000000000b1', 'key_' || n FROM generate_series(1, 200) n;
SET LOCAL client_min_messages = error;
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  $$INSERT INTO public.overlay_items (id, scene_id, type, config) VALUES
      ('84100000-0000-4000-8000-0000000000d3', '84100000-0000-4000-8000-0000000000b2', 'custom_widget',
       '{"widget_id": "84100000-0000-4000-8000-0000000000b5"}')$$,
  'at 200 rules the widget is still placed');
SELECT isnt_empty($$SELECT 1 FROM public.overlay_items WHERE id = '84100000-0000-4000-8000-0000000000d3'$$, 'and stays');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
