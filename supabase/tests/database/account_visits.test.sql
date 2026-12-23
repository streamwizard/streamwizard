-- One visit a day per account (20270225110000), for the account_active event.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(10);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5a000000-0000-4000-8000-000000000001', 'visits-one@test.local', '{"provider":"email"}', '{}'),
  ('5a000000-0000-4000-8000-000000000002', 'visits-objected@test.local', '{"provider":"email"}', '{}');

SET LOCAL ROLE service_role;

SELECT results_eq(
  $$SELECT days_since_last_visit FROM public.count_account_visit('5a000000-0000-4000-8000-000000000001')$$,
  ARRAY[NULL::integer], 'the first visit ever counts, with no visit before it');
SELECT is_empty(
  $$SELECT * FROM public.count_account_visit('5a000000-0000-4000-8000-000000000001')$$,
  'a second visit on the same day doesn''t count');

UPDATE public.account_visits SET last_visit_on = last_visit_on - 9 WHERE user_id = '5a000000-0000-4000-8000-000000000001';
SELECT results_eq(
  $$SELECT days_since_last_visit FROM public.count_account_visit('5a000000-0000-4000-8000-000000000001')$$,
  ARRAY[9], 'the first visit after nine days says nine');
SELECT is_empty(
  $$SELECT * FROM public.count_account_visit('5a000000-0000-4000-8000-000000000001')$$,
  'and counts once');
SELECT is(
  (SELECT last_visit_on FROM public.account_visits WHERE user_id = '5a000000-0000-4000-8000-000000000001'),
  (now() AT TIME ZONE 'utc')::date, 'today is the last visit now');

-- An objection stops it, and takes away what was kept.
SELECT isnt_empty(
  $$SELECT * FROM public.count_account_visit('5a000000-0000-4000-8000-000000000002')$$, 'counted before the objection');
INSERT INTO public.analytics_opt_outs (user_id) VALUES ('5a000000-0000-4000-8000-000000000002');
SELECT is_empty(
  $$SELECT * FROM public.count_account_visit('5a000000-0000-4000-8000-000000000002')$$, 'not after it');
SELECT is_empty(
  $$SELECT 1 FROM public.account_visits WHERE user_id = '5a000000-0000-4000-8000-000000000002'$$, 'and the last visit is gone');

SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT * FROM public.count_account_visit('5a000000-0000-4000-8000-000000000001')$$, '42501', NULL, 'a signed-in user can''t call it');
SELECT throws_ok('SELECT 1 FROM public.account_visits', '42501', NULL, 'or read the table');

SELECT * FROM finish();
ROLLBACK;
