-- overlay_item_live_states: owners read theirs and never write them, only the
-- service role runs the operations, and an edit in the editor wins
-- (20270221100700, 20270315141500).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(36);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('50900000-0000-4000-8000-0000000008a1', 'live-a@test.local', '{"provider":"email"}', '{}'),
  ('50900000-0000-4000-8000-0000000008b1', 'live-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug, is_active) VALUES
  ('50900000-0000-4000-8000-0000000008a2', '50900000-0000-4000-8000-0000000008a1', 'Main', 'live-states-main', true);
INSERT INTO public.overlay_items (id, scene_id, type, label, is_visible, config) VALUES
  ('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008a2', 'text_widget', 'Title', true, '{"text":"Designed","color":"#ffffff"}'),
  ('50900000-0000-4000-8000-0000000008c2', '50900000-0000-4000-8000-0000000008a2', 'timer_widget', 'Countdown', true, '{"countdownMode":"duration","durationSeconds":300,"startedBy":"workflow"}'),
  ('50900000-0000-4000-8000-0000000008c3', '50900000-0000-4000-8000-0000000008a2', 'timer_widget', 'Stopwatch', false, '{"countdownMode":"stopwatch","durationSeconds":300,"startedBy":"workflow"}'),
  ('50900000-0000-4000-8000-0000000008c4', '50900000-0000-4000-8000-0000000008a2', 'timer_widget', 'By itself', true, '{"countdownMode":"duration","durationSeconds":300}');

CREATE FUNCTION pg_temp.op(p_item text, p_op text, p_text text DEFAULT NULL, p_ms bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.apply_overlay_item_live_op('50900000-0000-4000-8000-0000000008a1',
    ('50900000-0000-4000-8000-0000000008' || p_item)::uuid, p_op, p_text, p_ms);
$$;
-- Puts a running timer's start back in time, since the clock doesn't move in here.
CREATE FUNCTION pg_temp.let_pass(p_item text, p_seconds int) RETURNS void
LANGUAGE sql AS $$
  UPDATE public.overlay_item_live_states SET timer_running_since = timer_running_since - make_interval(secs => p_seconds)
  WHERE item_id = ('50900000-0000-4000-8000-0000000008' || p_item)::uuid;
$$;

-- Show, hide and text -----------------------------------------------------------
SELECT is(pg_temp.op('c1', 'toggle') #>> '{state,visible}', 'false', 'toggle hides a visible element');
SELECT is(pg_temp.op('c1', 'toggle') #>> '{state,visible}', 'true', 'toggle shows it again');
SELECT is(pg_temp.op('c3', 'toggle') #>> '{state,visible}', 'true', 'toggle shows an element that is hidden in the design');
SELECT is(pg_temp.op('c1', 'hide') #>> '{state,visible}', 'false', 'hide hides');
SELECT is(pg_temp.op('c1', 'set_text', 'Live') #>> '{state,text}', 'Live', 'a text is set');
SELECT is(pg_temp.op('c1', 'set_text', 'Live 2') #>> '{state,visible}', 'false', 'and leaves the rest alone');
CREATE TEMP TABLE held AS SELECT revision FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1';
SELECT cmp_ok((pg_temp.op('c1', 'show') #>> '{state,revision}')::bigint, '>', (SELECT revision FROM held), 'every change raises the revision');
SELECT is(pg_temp.op('c2', 'set_text', 'x') ->> 'outcome', 'wrong_type', 'a timer has no text to set');

-- The same change again (a step that runs again after its answer got lost) ------
CREATE FUNCTION pg_temp.once(p_item text, p_op text, p_change text, p_ms bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.apply_overlay_item_live_op('50900000-0000-4000-8000-0000000008a1',
    ('50900000-0000-4000-8000-0000000008' || p_item)::uuid, p_op, NULL, p_ms, p_change);
$$;
SELECT is(pg_temp.once('c3', 'toggle', 'run:1') #>> '{state,visible}', 'false', 'a change with an id is made');
SELECT is(pg_temp.once('c3', 'toggle', 'run:1') #>> '{state,visible}', 'false', 'the same one again changes nothing');
SELECT is(pg_temp.once('c3', 'toggle', 'run:2') #>> '{state,visible}', 'true', 'the next one does');
SELECT is(pg_temp.once('c3', 'toggle', 'run:1') #>> '{state,visible}', 'true', 'and the first still counts as done');

-- Timers ------------------------------------------------------------------------
SELECT is(pg_temp.op('c1', 'timer_start') ->> 'outcome', 'wrong_type', 'a text is no timer');
SELECT is(pg_temp.op('c4', 'timer_start') ->> 'outcome', 'not_started_by_workflow', 'a timer that counts by itself is left alone');
SELECT is(pg_temp.op('c2', 'timer_add', NULL, 60000) #> '{state,timer}', '{"ms":360000,"runningForMs":null}'::jsonb, 'time can be added before the start');
SELECT is(pg_temp.op('c2', 'timer_start') #>> '{state,timer,ms}', '360000', 'start keeps that time');
SELECT pg_temp.let_pass('c2', 100);
SELECT ok((pg_temp.op('c2', 'timer_pause') #>> '{state,timer,ms}')::int BETWEEN 259000 AND 260000, 'pause keeps the time left');
SELECT ok(pg_temp.op('c2', 'timer_pause') #>> '{state,timer,runningForMs}' IS NULL, 'and stands still');
SELECT is(pg_temp.op('c2', 'timer_add', NULL, -999999) #>> '{state,timer,ms}', '0', 'taking off too much stops at zero');
SELECT is(pg_temp.op('c2', 'timer_start') #>> '{state,timer,ms}', '300000', 'a countdown at zero starts from the top');
SELECT pg_temp.let_pass('c2', 400);
SELECT is(pg_temp.op('c2', 'timer_add', NULL, 30000) #>> '{state,timer,ms}', '30000', 'time added after it ran out counts from zero');
SELECT ok((pg_temp.op('c2', 'timer_restart') #>> '{state,timer,runningForMs}')::int < 1000, 'restart runs from the top');
SELECT pg_temp.op('c3', 'timer_start');
SELECT pg_temp.let_pass('c3', 90);
SELECT ok((pg_temp.op('c3', 'timer_pause') #>> '{state,timer,ms}')::int BETWEEN 90000 AND 91000, 'a stopwatch counts up');
SELECT is((SELECT count(*)::int FROM public.list_overlay_live_states('50900000-0000-4000-8000-0000000008a2')), 3, 'the overlay page reads every live state');

-- Someone else ------------------------------------------------------------------
SELECT is(public.apply_overlay_item_live_op('50900000-0000-4000-8000-0000000008b1', '50900000-0000-4000-8000-0000000008c1', 'hide') ->> 'outcome',
  'gone', 'an element in another user''s overlay does not exist');
SELECT throws_ok($$SELECT pg_temp.op('c1', 'explode')$$, '22023', NULL, 'an unknown operation is refused');

-- Editing wins, as the owner -----------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000008a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_items SET config = config || '{"color":"#000000"}' WHERE id = '50900000-0000-4000-8000-0000000008c1';
SELECT is((SELECT text FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1'), 'Live 2',
  'another color keeps the live text');
UPDATE public.overlay_items SET config = config || '{"text":"New design"}' WHERE id = '50900000-0000-4000-8000-0000000008c1';
SELECT is((SELECT text FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1'), NULL,
  'a new text in the editor drops the live one');
SELECT is((SELECT visible FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1'), true,
  'and keeps what else was changed');
SELECT throws_ok($$UPDATE public.overlay_item_live_states SET text = 'forged'$$, '42501', NULL, 'the owner cannot write live states');
SELECT throws_ok($$SELECT public.apply_overlay_item_live_op('50900000-0000-4000-8000-0000000008a1', '50900000-0000-4000-8000-0000000008c1', 'hide')$$,
  '42501', NULL, 'or run an operation');

SET LOCAL "request.jwt.claims" TO '{"sub":"50900000-0000-4000-8000-0000000008b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.overlay_item_live_states', 'another user reads none of them');
RESET ROLE;

SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.overlay_item_live_states', '42501', NULL, 'visitors read none either');
RESET ROLE;

UPDATE held SET revision = (SELECT revision FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1');
DELETE FROM public.overlay_items WHERE id = '50900000-0000-4000-8000-0000000008c1';
SELECT is((SELECT count(*)::int FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c1'), 0,
  'a deleted element takes its live state along');
INSERT INTO public.overlay_items (id, scene_id, type, label, is_visible, config) VALUES
  ('50900000-0000-4000-8000-0000000008c1', '50900000-0000-4000-8000-0000000008a2', 'text_widget', 'Title', true, '{"text":"Designed"}');
SELECT cmp_ok((pg_temp.op('c1', 'hide') #>> '{state,revision}')::bigint, '>', (SELECT revision FROM held),
  'an element brought back with the same id goes on above the old revision');
SELECT pg_temp.op('c2', 'reset');
SELECT is((SELECT timer_ms FROM public.overlay_item_live_states WHERE item_id = '50900000-0000-4000-8000-0000000008c2'), NULL, 'reset puts the design back');

SELECT * FROM finish();
ROLLBACK;
