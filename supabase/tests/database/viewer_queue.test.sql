-- The viewer queue (20270312100000): who gets in, in which order they play,
-- and that nobody but the owner sees who is in it. And in Discord
-- (20270313100000): one person on two platforms, the card and the turns.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(75);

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
UPDATE public.viewer_queues SET opened_at = now() - interval '25 hours' WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.close_left_viewer_queues() u WHERE u = 'c0390000-0000-4000-8000-0000000000a1'), 0::bigint, 'also one that was open for more than a day');
RESET ROLE;
SAVEPOINT without_a_stream;
UPDATE public.broadcaster_live_status SET stream_ended_at = now() - interval '26 hours' WHERE broadcaster_id = '939000001';
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.close_left_viewer_queues() u WHERE u = 'c0390000-0000-4000-8000-0000000000a1'), 1::bigint, 'opened without a stream, it is over after a day');
RESET ROLE;
ROLLBACK TO SAVEPOINT without_a_stream;
UPDATE public.broadcaster_live_status SET stream_ended_at = now() - interval '31 minutes' WHERE broadcaster_id = '939000001';
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.close_left_viewer_queues() u WHERE u = 'c0390000-0000-4000-8000-0000000000a1'), 1::bigint, 'half an hour after the stream it is over');
SELECT is((SELECT count(*) FROM public.viewer_queue_entries WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1'), 0::bigint, 'and nobody is kept');

-- In Discord ------------------------------------------------------------------------------

RESET ROLE;
INSERT INTO public.discord_servers (guild_id, user_id, name, added_by_discord_user_id)
  VALUES ('939000000000000011', 'c0390000-0000-4000-8000-0000000000a1', 'Server', '9');
CREATE FUNCTION pg_temp.from_discord(p_id text, p_name text, p_game_name text DEFAULT NULL, p_sub boolean DEFAULT NULL) RETURNS text LANGUAGE sql AS
  $$SELECT outcome || coalesce(' ' || place, '') FROM public.join_viewer_queue('c0390000-0000-4000-8000-0000000000a1', NULL, p_name, p_game_name, p_sub, p_id, '939000000000000011')$$;
CREATE FUNCTION pg_temp.link(p_discord text, p_twitch text) RETURNS void LANGUAGE sql AS
  $$INSERT INTO public.discord_viewer_links (discord_user_id, twitch_user_id, twitch_login, twitch_display_name) VALUES (p_discord, lower(p_twitch), lower(p_twitch), p_twitch)$$;
CREATE FUNCTION pg_temp.cards() RETURNS bigint LANGUAGE sql AS
  $$SELECT count(*) FROM public.claim_discord_queue_cards() c WHERE c.user_id = 'c0390000-0000-4000-8000-0000000000a1'$$;
CREATE FUNCTION pg_temp.turns() RETURNS text LANGUAGE sql AS
  $$SELECT coalesce(string_agg(t.discord_user_id, ' ' ORDER BY t.discord_user_id), '') FROM public.claim_discord_queue_turns() t WHERE t.user_id = 'c0390000-0000-4000-8000-0000000000a1'$$;
CREATE FUNCTION pg_temp.starts_over() RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.viewer_queue_entries WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
  UPDATE public.viewer_queues SET is_open = true, ask_game_name = false, new_first = false, subs_first = false, max_waiting = 50, players_per_game = 1
  WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1' $$;
SELECT pg_temp.starts_over();

SELECT throws_ok($$INSERT INTO public.viewer_queue_entries (user_id, name) VALUES ('c0390000-0000-4000-8000-0000000000a1', 'x')$$, '23514', NULL, 'an entry is of somebody');
SELECT is(pg_temp.from_discord('1', 'Gus'), 'joined 1', 'somebody joins in Discord');
SELECT is(pg_temp.from_discord('1', 'Gus'), 'already 1', 'once');
SELECT is(pg_temp.joins('Hal'), 'joined 2', 'next to who joins on Twitch');
SELECT is((SELECT twitch_user_id FROM public.viewer_queue_entries WHERE name = 'Gus'), NULL, 'without a Twitch account');

-- Hal joined on Twitch second, and in Discord third.
SELECT pg_temp.from_discord('3', 'Ivy');
SELECT is(pg_temp.from_discord('2', 'hal_discord'), 'joined 4', 'an account nobody connected is somebody else');
SELECT pg_temp.link('2', 'Hal');
SELECT is(pg_temp.from_discord('2', 'hal_discord'), 'already 2', 'connected, they are one person with their first place');
SELECT is(pg_temp.waiting(), 'Gus Hal Ivy', 'with their Twitch name');
SELECT is((SELECT discord_user_id || ' ' || twitch_user_id FROM public.viewer_queue_entries WHERE name = 'Hal'), '2 hal', 'and both accounts');

-- The other way around: Discord was first.
SELECT pg_temp.joins('Jan');
SELECT is(pg_temp.joins('Gus_TV'), 'joined 5', 'on Twitch later than in Discord');
SELECT pg_temp.link('1', 'Gus_TV');
SELECT is(pg_temp.next(1), 'Gus_TV', 'who connects in between plays at their first place');
SELECT is(pg_temp.waiting(), 'Hal Ivy Jan', 'and doesn''t wait a second time');
SELECT is(public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', p_discord_user_id => '2'), true, 'they leave in Discord');
SELECT is(pg_temp.waiting(), 'Ivy Jan', 'and are out on Twitch too');
SELECT pg_temp.link('4', 'Jan');
SELECT is(pg_temp.from_discord('4', 'jan_discord'), 'already 2', 'joined on Twitch, then a press in Discord');
SELECT is(public.leave_viewer_queue('c0390000-0000-4000-8000-0000000000a1', p_entry_id => (SELECT id FROM public.viewer_queue_entries WHERE name = 'Ivy')), true, 'the streamer takes somebody out');
SELECT is(pg_temp.waiting(), 'Jan', 'by their entry');

-- Whose turn it is, for who joined in Discord.
SELECT is(pg_temp.turns(), '1', 'whose turn it is hears it');
SELECT is(pg_temp.turns(), '', 'once');
SELECT pg_temp.joins('Kim');
SELECT pg_temp.next(2);
SELECT is(pg_temp.turns(), '4', 'who only used Twitch isn''t looked up in Discord');
SELECT pg_temp.from_discord('4', 'jan_discord');
SELECT pg_temp.next(1);
UPDATE public.viewer_queues SET round_at = now() - interval '10 minutes' WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.turns(), '', 'and nobody ten minutes later');

-- The card.
SELECT is(pg_temp.cards(), 0::bigint, 'without a card nothing is drawn');
INSERT INTO public.discord_queue_cards (guild_id, channel_id, message_id, shows)
  SELECT '939000000000000011', '1', '2', updated_at - interval '1 second' FROM public.viewer_queues WHERE user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.cards(), 1::bigint, 'a card that shows an old queue is drawn');
SELECT is(pg_temp.cards(), 0::bigint, 'not again right away');
UPDATE public.discord_queue_cards c SET draw_after = now(), shows = q.updated_at FROM public.viewer_queues q WHERE q.user_id = 'c0390000-0000-4000-8000-0000000000a1';
SELECT is(pg_temp.cards(), 0::bigint, 'nor when nothing changed');
UPDATE public.discord_queue_cards SET shows = shows - interval '1 second';
UPDATE public.discord_servers SET removed_at = now() WHERE guild_id = '939000000000000011';
SELECT is(pg_temp.cards(), 0::bigint, 'nor in a server the bot is out of');

SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT * FROM public.discord_queue_cards', '42501', NULL, 'the card is the bot''s own');
SELECT throws_ok('SELECT * FROM public.claim_discord_queue_turns()', '42501', NULL, 'and so are the turns');
RESET ROLE;
SELECT pg_temp.starts_over();

SELECT * FROM finish();
ROLLBACK;
