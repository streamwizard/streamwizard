-- The viewer queue (20270312100000): who gets in, in which order they play,
-- and that nobody but the owner sees who is in it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(45);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0390000-0000-4000-8000-0000000000a1', 'queue-a@test.local', '{"provider":"email"}', '{}'),
  ('c0390000-0000-4000-8000-0000000000b1', 'queue-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES
  ('c0390000-0000-4000-8000-0000000000a1'), ('c0390000-0000-4000-8000-0000000000b1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_user_id, twitch_username) VALUES
  ('c0390000-0000-4000-8000-0000000000a1', '939000001', 'queue_a'),
  ('c0390000-0000-4000-8000-0000000000b1', '939000002', 'queue_b');

CREATE FUNCTION pg_temp.joins(p_name text, p_game_name text DEFAULT NULL, p_sub boolean DEFAULT false) RETURNS text LANGUAGE sql AS
  $$SELECT outcome || coalesce(' ' || place, '') FROM public.join_viewer_queue('c0390000-0000-4000-8000-0000000000a1', lower(p_name), p_name, p_game_name, p_sub)$$;
CREATE FUNCTION pg_temp.waiting() RETURNS text LANGUAGE sql AS
  $$SELECT coalesce(string_agg(name, ' ' ORDER BY place), '') FROM public.waiting_in_queue('c0390000-0000-4000-8000-0000000000a1')$$;
CREATE FUNCTION pg_temp.next(p_count int DEFAULT NULL, p_key text DEFAULT NULL, p_after int DEFAULT NULL) RETURNS text LANGUAGE sql AS
  $$SELECT coalesce(string_agg(name, ' '), '') FROM public.take_next_in_queue('c0390000-0000-4000-8000-0000000000a1', p_count, p_key, p_after)$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;

SET LOCAL ROLE service_role;
SELECT is(pg_temp.joins('Anna'), 'closed', 'nobody joins a queue that was never opened');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0390000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$INSERT INTO public.viewer_queues (user_id, is_open) VALUES ('c0390000-0000-4000-8000-0000000000a1', true)
  ON CONFLICT (user_id) DO UPDATE SET user_id = excluded.user_id, is_open = excluded.is_open$$, 'the owner opens it');
SELECT results_eq('SELECT players_per_game, max_waiting, opened_at = now() FROM public.viewer_queues', $$VALUES (4, 50, true)$$, 'with settings that work for most');
SELECT throws_ok($$INSERT INTO public.viewer_queues (user_id) VALUES ('c0390000-0000-4000-8000-0000000000b1')$$, '42501', NULL, 'not for somebody else');
SELECT throws_ok($$UPDATE public.viewer_queues SET user_id = 'c0390000-0000-4000-8000-0000000000b1'$$, '42501', NULL, 'and it can''t be given away');
SELECT throws_ok('UPDATE public.viewer_queues SET round = 9', '42501', NULL, 'the round is for the functions');
SELECT throws_ok('UPDATE public.viewer_queues SET players_per_game = 51', '23514', NULL, 'at most 50 play');
SELECT throws_ok('UPDATE public.viewer_queues SET max_waiting = 501', '23514', NULL, 'and 500 wait');
SELECT throws_ok($$INSERT INTO public.viewer_queue_entries (user_id, twitch_user_id, name) VALUES ('c0390000-0000-4000-8000-0000000000a1', '1', 'x')$$, '42501', NULL, 'people come in through chat');
SELECT throws_ok($$SELECT public.join_viewer_queue('c0390000-0000-4000-8000-0000000000a1', '1', 'x', NULL, false)$$, '42501', NULL, 'never straight from a browser');
SELECT throws_ok($$SELECT public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', '1')$$, '42501', NULL, 'nor out');
SELECT throws_ok($$SELECT public.take_next_in_queue('c0390000-0000-4000-8000-0000000000a1')$$, '42501', NULL, 'nor to play');
SELECT throws_ok('SELECT public.close_left_viewer_queues()', '42501', NULL, 'and only the engine cleans up');

SET LOCAL ROLE service_role;
SELECT is(pg_temp.joins('Anna'), 'joined 1', 'the first one in');
SELECT is(pg_temp.joins('Ben'), 'joined 2', 'the second one');
SELECT is(pg_temp.joins('Anna', 'AnnaPlays'), 'already 1', 'twice is once');
SELECT is((SELECT game_name FROM public.viewer_queue_entries WHERE name = 'Anna'), 'AnnaPlays', 'but it takes their name in the game');
SELECT is(pg_temp.joins('Cleo', NULL, true), 'joined 3', 'a subscriber waits like everyone');
UPDATE public.viewer_queues SET max_waiting = 3 WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.joins('Dan'), 'full', 'no more than there is room for');
SELECT is(pg_temp.joins('Ben'), 'already 2', 'who waits still hears their place');
UPDATE public.viewer_queues SET max_waiting = 50, subs_first = true WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.waiting(), 'Cleo Anna Ben', 'subscribers first, for who already waits too');
UPDATE public.viewer_queues SET subs_first = false WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';

SELECT is(pg_temp.next(1, NULL, 0), 'Anna', 'the first one plays');
SELECT is(pg_temp.next(1, NULL, 0), '', 'a double press takes nobody');
SELECT is(pg_temp.joins('Dan'), 'joined 3', 'somebody new');
SELECT is(pg_temp.joins('Anna'), 'joined 4', 'who plays can wait for another game, behind who didn''t play');
SELECT is(pg_temp.joins('Eve'), 'joined 4', 'and somebody new goes before them');
UPDATE public.viewer_queues SET new_first = false WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.waiting(), 'Ben Cleo Dan Anna Eve', 'unless the streamer wants it by time');
UPDATE public.viewer_queues SET new_first = true WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
UPDATE public.viewer_queue_entries SET moved_up_at = now() WHERE name = 'Dan';
SELECT is(pg_temp.waiting(), 'Dan Ben Cleo Eve Anna', 'who is moved up is first');

SELECT is(pg_temp.next(2, 'step-1'), 'Ben Dan', 'a workflow takes the next two');
SELECT is(pg_temp.next(2, 'step-1'), 'Ben Dan', 'its second try gets the same ones');
SELECT is((SELECT round FROM public.viewer_queues WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1'), 2, 'which is one round');
SELECT is(public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', 'cleo'), true, 'somebody leaves');
SELECT is(public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', 'cleo'), false, 'once');
SELECT is((SELECT count(*) FROM public.viewer_queue_entries WHERE name = 'Cleo'), 0::bigint, 'and nothing of them stays');
SELECT is(public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', 'ben'), true, 'also in the middle of a game');
SELECT is(pg_temp.next(), 'Anna Eve', 'without a number it is as many as the streamer set, or who there is');
SELECT is(pg_temp.next(), '', 'then nobody waits');
SELECT is((SELECT count(*) FROM public.viewer_queue_entries e JOIN public.viewer_queues q USING (user_id) WHERE e.playing_round = q.round), 2::bigint, 'and they play on');

UPDATE public.viewer_queues SET ask_game_name = true WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.joins('Fay'), 'needs_name', 'it can ask for a name in the game');
SELECT is(pg_temp.joins('Anna'), 'joined 1', 'which they give once');
UPDATE public.viewer_queues SET is_open = false WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.joins('Eve', 'x'), 'closed', 'closed, nobody comes in');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0390000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is(pg_temp.waiting() || (SELECT count(*) FROM public.viewer_queue_entries) || (SELECT count(*) FROM public.viewer_queues), '00', 'another account sees nothing of it');

RESET ROLE;
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, is_live, stream_ended_at) VALUES ('939000001', 'queue_a', false, now() - interval '10 minutes')
  ON CONFLICT (broadcaster_id) DO UPDATE SET is_live = false, stream_ended_at = excluded.stream_ended_at;
UPDATE public.viewer_queues SET opened_at = now() - interval '2 hours' WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.close_left_viewer_queues() u WHERE u = 'c0390000-0000-4000-8000-0000000000a1'), 0::bigint, 'a stream that dropped keeps its queue');
RESET ROLE;
UPDATE public.broadcaster_live_status SET stream_ended_at = now() - interval '31 minutes' WHERE broadcaster_id = '939000001';
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.close_left_viewer_queues() u WHERE u = 'c0390000-0000-4000-8000-0000000000a1'), 1::bigint, 'half an hour after the stream it is over');
SELECT is((SELECT count(*) FROM public.viewer_queue_entries WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1'), 0::bigint, 'and nobody is kept');

SELECT * FROM finish();
ROLLBACK;
