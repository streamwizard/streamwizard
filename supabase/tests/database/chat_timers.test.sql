-- Timers (20270311100000): they stay with their owner, who can't write what the
-- engine keeps, and the engine only gets the ones of channels that are live.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(32);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0380000-0000-4000-8000-0000000000a1', 'timers-a@test.local', '{"provider":"email"}', '{}'),
  ('c0380000-0000-4000-8000-0000000000b1', 'timers-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES
  ('c0380000-0000-4000-8000-0000000000a1'), ('c0380000-0000-4000-8000-0000000000b1') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_user_id, twitch_username) VALUES
  ('c0380000-0000-4000-8000-0000000000a1', '938000001', 'timers_a'),
  ('c0380000-0000-4000-8000-0000000000b1', '938000002', 'timers_b');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0380000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'Discord', ARRAY['Join us', 'Come say hi'])$$, 'the owner adds a timer');
SELECT results_eq('SELECT every_minutes, min_chat_messages, highlight, enabled, posts FROM public.chat_timers', $$VALUES (15, 5, false, true, 0)$$, 'with settings that work for most');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'DISCORD', ARRAY['x'])$$, '23505', NULL, 'a name is there once, whatever the capitals');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', '  ', ARRAY['x'])$$, '23514', NULL, 'it has a name');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', repeat('x', 41), ARRAY['x'])$$, '23514', NULL, 'that is short');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'a', '{}')$$, '23514', NULL, 'it says something');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'a', ARRAY['x', ''])$$, '23514', NULL, 'every time');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'a', array_fill('x'::text, ARRAY[11]))$$, '23514', NULL, 'at most 10 messages');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages, every_minutes) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'a', ARRAY['x'], 4)$$, '23514', NULL, 'not more often than every 5 minutes');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages, min_chat_messages) VALUES ('c0380000-0000-4000-8000-0000000000a1', 'a', ARRAY['x'], -1)$$, '23514', NULL, 'nor for less than no chat');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000b1', 'a', ARRAY['x'])$$, '42501', NULL, 'not for somebody else');
SELECT throws_ok('UPDATE public.chat_timers SET last_posted_at = NULL', '42501', NULL, 'when it posted is for the engine');
SELECT throws_ok($$UPDATE public.chat_timers SET problem = 'x'$$, '42501', NULL, 'and so is what went wrong');
SELECT throws_ok('UPDATE public.chat_timers SET enabled_at = now()', '42501', NULL, 'and when it was switched on');
SELECT throws_ok('SELECT * FROM public.running_chat_timers()', '42501', NULL, 'only the engine asks which ones run');

RESET ROLE;
UPDATE public.chat_timers SET enabled_at = '2026-01-01', last_posted_at = '2026-01-02', messages_missing = 3, problem = 'Twitch said no' WHERE name = 'Discord';
SET LOCAL ROLE authenticated;
SELECT lives_ok($$UPDATE public.chat_timers SET name = 'Our Discord'$$, 'a new name');
SELECT results_eq('SELECT messages_missing, problem FROM public.chat_timers', $$VALUES (3, 'Twitch said no')$$, 'changes nothing about how it is doing');
SELECT lives_ok($$UPDATE public.chat_timers SET messages = ARRAY['Join us']$$, 'another text');
SELECT results_eq($$SELECT messages_missing, problem, enabled_at = '2026-01-01', last_posted_at = '2026-01-02' FROM public.chat_timers$$, $$VALUES (NULL::int, NULL::text, true, true)$$, 'forgets the problem, but not its minutes');
SELECT lives_ok('UPDATE public.chat_timers SET enabled = false', 'it goes off');
SELECT results_eq($$SELECT enabled_at = '2026-01-01' FROM public.chat_timers$$, ARRAY[true], 'which starts nothing');
SELECT lives_ok('UPDATE public.chat_timers SET enabled = true', 'and on');
SELECT results_eq('SELECT enabled_at = now() FROM public.chat_timers', ARRAY[true], 'which starts its minutes again');

SET LOCAL "request.jwt.claims" TO '{"sub":"c0380000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT count(*) FROM public.chat_timers), 0::bigint, 'another account sees none of them');
SELECT results_eq($$WITH gone AS (DELETE FROM public.chat_timers RETURNING 1) SELECT count(*)::int FROM gone$$, ARRAY[0], 'and removes none');
SELECT lives_ok($$INSERT INTO public.chat_timers (user_id, name, messages) SELECT 'c0380000-0000-4000-8000-0000000000b1', 'n' || n, ARRAY['x'] FROM generate_series(1, 20) n$$, 'an account has room for 20');
SELECT throws_ok($$INSERT INTO public.chat_timers (user_id, name, messages) VALUES ('c0380000-0000-4000-8000-0000000000b1', 'x', ARRAY['x'])$$, '23514', NULL, 'and no more');

SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.chat_timers', '42501', NULL, 'signed out there is nothing to read');

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT is((SELECT count(*) FROM public.running_chat_timers() WHERE broadcaster_id LIKE '93800000_'), 0::bigint, 'nobody is live, so none runs');
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, is_live, stream_started_at) VALUES
  ('938000001', 'timers_a', true, '2026-01-03'), ('938000002', 'timers_b', false, '2026-01-03');
SELECT results_eq($$SELECT user_id, broadcaster_id, stream_started_at FROM public.running_chat_timers() WHERE broadcaster_id LIKE '93800000_'$$,
  $$VALUES ('c0380000-0000-4000-8000-0000000000a1'::uuid, '938000001', '2026-01-03'::timestamptz)$$, 'live, it runs');
UPDATE public.chat_timers SET enabled = false WHERE user_id = 'c0380000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.running_chat_timers() WHERE broadcaster_id LIKE '93800000_'), 0::bigint, 'switched off it doesn''t');
RESET ROLE;

DELETE FROM auth.users WHERE id = 'c0380000-0000-4000-8000-0000000000a1';
SELECT is((SELECT count(*) FROM public.chat_timers WHERE user_id = 'c0380000-0000-4000-8000-0000000000a1'), 0::bigint, 'and they go with the account');

SELECT * FROM finish();
ROLLBACK;
