-- Quotes (20270309100000): they stay with their owner, each has a number of its
-- own that never changes, and an account has at most 1000.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c0370000-0000-4000-8000-0000000000a1', 'quotes-a@test.local', '{"provider":"email"}', '{}'),
  ('c0370000-0000-4000-8000-0000000000b1', 'quotes-b@test.local', '{"provider":"email"}', '{}');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c0370000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.quotes (user_id, text, game) VALUES
  ('c0370000-0000-4000-8000-0000000000a1', 'One', 'Minecraft'),
  ('c0370000-0000-4000-8000-0000000000a1', 'Two', ''),
  ('c0370000-0000-4000-8000-0000000000a1', 'Three', '')$$, 'the owner adds quotes');
SELECT results_eq('SELECT number, text FROM public.quotes ORDER BY number', $$VALUES (1, 'One'), (2, 'Two'), (3, 'Three')$$, 'each gets the next number');
SELECT lives_ok('DELETE FROM public.quotes WHERE number = 2', 'one can go');
SELECT results_eq($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000a1', 'Four') RETURNING number$$, ARRAY[4], 'and the others keep their number');
SELECT lives_ok($$UPDATE public.quotes SET text = 'First', game = '', quoted_on = '2026-01-02' WHERE number = 1$$, 'what it says can change');
SELECT throws_ok('UPDATE public.quotes SET number = 9 WHERE number = 1', '42501', NULL, 'its number can''t');
SELECT throws_ok($$INSERT INTO public.quotes (user_id, number, text) VALUES ('c0370000-0000-4000-8000-0000000000a1', 9, 'x')$$, '42501', NULL, 'nor be picked');
SELECT throws_ok($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000a1', '')$$, '23514', NULL, 'a quote says something');
SELECT throws_ok($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000a1', repeat('x', 401))$$, '23514', NULL, 'and fits in a chat message');
SELECT throws_ok($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000b1', 'x')$$, '42501', NULL, 'not for somebody else');

SET LOCAL "request.jwt.claims" TO '{"sub":"c0370000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT count(*) FROM public.quotes), 0::bigint, 'another account sees none of them');
SELECT results_eq($$WITH gone AS (DELETE FROM public.quotes RETURNING 1) SELECT count(*)::int FROM gone$$, ARRAY[0], 'and removes none');
SELECT results_eq($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000b1', 'Mine') RETURNING number$$, ARRAY[1], 'it starts at 1 itself');

SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.quotes', '42501', NULL, 'signed out there is nothing to read');

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok($$INSERT INTO public.quotes (user_id, text) SELECT 'c0370000-0000-4000-8000-0000000000a1', 'n' || n FROM generate_series(1, 997) n$$, 'the server adds them too');
SELECT throws_ok($$INSERT INTO public.quotes (user_id, text) VALUES ('c0370000-0000-4000-8000-0000000000a1', 'x')$$, '23514', 'quotes row limit reached (1000)', 'and stops at 1000');
SELECT is((SELECT count(DISTINCT number) FROM public.quotes WHERE user_id = 'c0370000-0000-4000-8000-0000000000a1'), 1000::bigint, 'every number is there once');
RESET ROLE;

SELECT lives_ok($$DELETE FROM auth.users WHERE id = 'c0370000-0000-4000-8000-0000000000a1'$$, 'the account can be deleted');
SELECT is((SELECT count(*) FROM public.quotes WHERE user_id = 'c0370000-0000-4000-8000-0000000000a1'), 0::bigint, 'and its quotes go with it');

SELECT * FROM finish();
ROLLBACK;
