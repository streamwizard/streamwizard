-- Workflow state writes: op ids make a retried write land once
-- (20270228110000), and viewer values stay with their owner, follow their
-- key's type and default, and reset per stream (20270228110300).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(57);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('55600000-0000-4000-8000-0000000000a1', 'sw556-viewer-a@test.local', '{"provider":"email"}', '{}'),
  ('55600000-0000-4000-8000-0000000000b1', 'sw556-viewer-b@test.local', '{"provider":"email"}', '{}');

-- Channel values: op ids ----------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1', 'run-1:2'))->>'value',
  '1', 'the first write with an op id lands');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1', 'run-1:2'))->>'value',
  '1', 'the same op id again changes nothing and returns the current value');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1', 'run-1:3'))->>'value',
  '2', 'a new op id writes');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1'))->>'value',
  '3', 'a write without an op id behaves as before');
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"55600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$SELECT public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1', 'mine')$$,
  '42501', NULL, 'a signed-in caller cannot use op ids');
SELECT throws_ok('SELECT 1 FROM public.user_state_op_log', '42501', NULL, 'a signed-in caller cannot read the op log');
RESET ROLE;

-- Viewer value keys ---------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"55600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$INSERT INTO public.viewer_state_definitions (user_id, key, label, value_type, default_value, reset_policy)
  VALUES ('55600000-0000-4000-8000-0000000000a1', 'points', 'Points', 'number', '10', 'never'),
         ('55600000-0000-4000-8000-0000000000a1', 'round_hits', 'Hits', 'number', '0', 'stream'),
         ('55600000-0000-4000-8000-0000000000a1', 'game', 'Favourite game', 'text', '""', 'never')$$,
  'the owner makes viewer value keys');
SELECT throws_ok($$INSERT INTO public.viewer_state_definitions (user_id, key, value_type, default_value)
  VALUES ('55600000-0000-4000-8000-0000000000a1', 'bad', 'number', '"x"')$$,
  '23514', NULL, 'a default must match the key''s type');
SELECT throws_ok($$INSERT INTO public.viewer_states (user_id, key, viewer_id, value)
  VALUES ('55600000-0000-4000-8000-0000000000a1', 'points', '1', '5')$$,
  '42501', NULL, 'the owner cannot insert viewer rows directly');
SELECT throws_ok($$SELECT public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '1', 'set', '5')$$,
  '42501', NULL, 'the owner cannot call the write function');
RESET ROLE;

-- Writes from the server ----------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '111', 'get'))->>'value',
  '10', 'a viewer without a value reads the default');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '111', 'increment', '5', 'Alice', 'run-2:1'))->>'value',
  '15', 'adding starts from the default');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '111', 'increment', '5', 'Alice', 'run-2:1'))->>'value',
  '15', 'a retried add with the same op id lands once');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '222', 'set', '40', 'Bob'))->>'value',
  '40', 'set writes a number');
SELECT throws_ok($$SELECT public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '222', 'set', '"lots"')$$,
  '22023', NULL, 'a number key refuses text');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'game', '111', 'set', '42'))->'value',
  '"42"'::jsonb, 'a text key stores what it gets as text');
SELECT throws_ok($$SELECT public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'game', '111', 'increment', '1')$$,
  '22023', NULL, 'adding to a text key is refused');
SELECT throws_ok($$SELECT public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'nope', '111', 'get')$$,
  'P0002', NULL, 'a key the streamer never made is refused');
SELECT results_eq($$SELECT viewer_name, value FROM public.top_viewer_states('55600000-0000-4000-8000-0000000000a1', 'points', 5)$$,
  $$VALUES ('Bob'::text, 40::numeric), ('Alice'::text, 15::numeric)$$, 'the leaderboard sorts highest first');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'round_hits', '111', 'increment', '3'))->>'value',
  '3', 'a per-stream value counts up');
SELECT lives_ok($$SELECT public.reset_stream_states('55600000-0000-4000-8000-0000000000a1')$$, 'a new stream starts');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'round_hits', '111', 'get'))->>'exists',
  'false', 'a new stream clears per-stream viewer values');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '111', 'get'))->>'value',
  '15', 'a new stream keeps values that never reset');
RESET ROLE;

-- Can go below 0 -----------------------------------------------------------
INSERT INTO public.user_state_definitions (user_id, key, allow_negative) VALUES
  ('55600000-0000-4000-8000-0000000000a1', 'lives', false), ('55600000-0000-4000-8000-0000000000a1', 'score', true);
INSERT INTO public.viewer_state_definitions (user_id, key, allow_negative) VALUES
  ('55600000-0000-4000-8000-0000000000a1', 'debt', true);
SET LOCAL ROLE service_role;
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'unset', 'increment', '-2'))->>'value',
  '-2', 'a channel value without settings can go below 0');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'score', 'increment', '-2'))->>'value',
  '-2', 'one that may go below 0 does');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'increment', '-2'))->>'value',
  '0', 'one that may not starts at 0, not below');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'increment', '3'))->>'value',
  '3', 'and counts up from there');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'increment', '-5'))->>'value',
  '0', 'taking away too much stops at 0');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'set', '-7'))->>'value',
  '0', 'setting it below 0 saves 0');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'set', '"-7"'))->>'value',
  '-7', 'text that looks like a number is left alone');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '333', 'increment', '-50'))->>'value',
  '0', 'a new viewer stops at 0');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '222', 'increment', '-50'))->>'value',
  '0', 'a viewer who has some stops at 0');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '222', 'set', '40'))->>'value',
  '40', 'a viewer can be set back up');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'debt', '222', 'increment', '-50'))->>'value',
  '-50', 'a viewer value that may go below 0 does');
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"55600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'lives', 'set', '-3'))->>'value',
  '0', 'the streamer''s own change stops at 0 too');
RESET ROLE;
DELETE FROM public.viewer_state_definitions WHERE user_id = '55600000-0000-4000-8000-0000000000a1' AND key = 'debt';

-- Yes or no -----------------------------------------------------------------
INSERT INTO public.user_state_definitions (user_id, key, reset_value) VALUES ('55600000-0000-4000-8000-0000000000a1', 'starts_yes', 'true');
INSERT INTO public.viewer_state_definitions (user_id, key, value_type, default_value) VALUES
  ('55600000-0000-4000-8000-0000000000a1', 'greeted', 'boolean', 'false');
SELECT throws_ok($$INSERT INTO public.viewer_state_definitions (user_id, key, value_type, default_value)
  VALUES ('55600000-0000-4000-8000-0000000000a1', 'bad_yes_no', 'boolean', '0')$$,
  '23514', NULL, 'a yes or no starts as one');
SET LOCAL ROLE service_role;
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'giveaway', 'toggle', NULL, 'run-9:1'))->>'value',
  'true', 'flipping a channel value that is not there makes it yes');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'giveaway', 'toggle', NULL, 'run-9:1'))->>'value',
  'true', 'a retried flip lands once');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'giveaway', 'toggle', NULL, NULL))->>'value',
  'false', 'flipping again makes it no');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'starts_yes', 'toggle', NULL, NULL))->>'value',
  'false', 'a value that starts as yes flips to no');
SELECT throws_ok($$SELECT (public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'score', 'toggle', NULL, NULL))->>'value'$$,
  '22023', NULL, 'a number cannot be flipped');
SELECT throws_ok($$SELECT (public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'giveaway', 'increment', '1', NULL))->>'value'$$,
  '22023', NULL, 'a yes or no cannot be added to');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'greeted', '222', 'toggle', NULL, NULL, 'run-9:2'))->>'value',
  'true', 'a new viewer flips from no to yes');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'greeted', '222', 'toggle', NULL, NULL, 'run-9:2'))->>'value',
  'true', 'a retried viewer flip lands once');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'greeted', '222', 'toggle', NULL, NULL, NULL))->>'value',
  'false', 'and back to no');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'greeted', '222', 'set', 'true', NULL, NULL))->>'value',
  'true', 'a viewer can be set to yes');
SELECT throws_ok($$SELECT (public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'greeted', '222', 'set', '"yes"', NULL, NULL))->>'value'$$,
  '22023', NULL, 'a viewer yes or no refuses text');
SELECT throws_ok($$SELECT (public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'points', '222', 'toggle', NULL, NULL, NULL))->>'value'$$,
  '22023', NULL, 'a viewer number cannot be flipped');
RESET ROLE;
DELETE FROM public.viewer_state_definitions WHERE user_id = '55600000-0000-4000-8000-0000000000a1' AND key = 'greeted';

-- Caps ----------------------------------------------------------------------
-- An upsert fires BEFORE INSERT triggers for rows that exist, so a full list
-- must still take changes to what is in it.
INSERT INTO public.viewer_state_definitions (user_id, key)
SELECT '55600000-0000-4000-8000-0000000000a1', 'fill_' || n FROM generate_series(1, 17) n;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"55600000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$INSERT INTO public.viewer_state_definitions (user_id, key)
  VALUES ('55600000-0000-4000-8000-0000000000a1', 'one_more')$$, '23514', NULL, 'a 21st viewer value is refused');
SELECT lives_ok($$INSERT INTO public.viewer_state_definitions (user_id, key) VALUES ('55600000-0000-4000-8000-0000000000a1', 'points')
  ON CONFLICT (user_id, key) DO UPDATE SET reset_policy = 'stream'$$, 'one of the 20 can still be changed');
RESET ROLE;

INSERT INTO public.viewer_states (user_id, key, viewer_id, value)
SELECT '55600000-0000-4000-8000-0000000000a1', 'fill_1', n::text, '1' FROM generate_series(1, 10000) n;
SELECT throws_ok($$SELECT public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'fill_1', '10001', 'increment', '1')$$,
  '23514', NULL, 'a 10,001st viewer is refused');
SELECT is((public.apply_viewer_state_op('55600000-0000-4000-8000-0000000000a1', 'fill_1', '10000', 'increment', '1'))->>'value',
  '2', 'a viewer who is already there still counts up');

INSERT INTO public.user_states (user_id, key, value)
SELECT '55600000-0000-4000-8000-0000000000a1', 'fill_' || n, '1'
FROM generate_series(1, 200 - (SELECT count(*)::integer FROM public.user_states WHERE user_id = '55600000-0000-4000-8000-0000000000a1')) n;
SELECT throws_ok($$SELECT public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'one_more', 'set', '1')$$,
  '23514', NULL, 'a 201st channel value is refused');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'increment', '1'))->>'value',
  '4', 'a channel value that is already there still counts up');
SELECT is((public.apply_user_state_op('55600000-0000-4000-8000-0000000000a1', 'deaths', 'set', '9'))->>'value',
  '9', 'and can still be set');

-- Other users ---------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"55600000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty('SELECT 1 FROM public.viewer_states', 'another user reads none of A''s viewer values');
SELECT is_empty(
  $$WITH d AS (DELETE FROM public.viewer_state_definitions WHERE user_id = '55600000-0000-4000-8000-0000000000a1' RETURNING 1) SELECT * FROM d$$,
  'another user cannot delete A''s keys');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
