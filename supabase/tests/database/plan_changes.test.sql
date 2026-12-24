-- Plan changes for the plan_changed event (20270225110100): each difference
-- once, whoever wrote it, with the reason.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5b000000-0000-4000-8000-000000000001', 'plans-granted@test.local', '{"provider":"email"}', '{}'),
  ('5b000000-0000-4000-8000-000000000002', 'plans-paid@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.products (id, name) VALUES ('plan_test', 'Plan test'), ('plan_test_two', 'Plan test two');
INSERT INTO public.plans (id, product_id, name) VALUES
  ('plan_test_small', 'plan_test', 'Small'),
  ('plan_test_big', 'plan_test', 'Big'),
  ('plan_test_other', 'plan_test_two', 'Other');

-- What the tests read: only this file's accounts.
CREATE FUNCTION pg_temp.changes() RETURNS TABLE (account text, plan text, previous_plan text, reason text)
LANGUAGE sql AS $$
  SELECT right(user_id::text, 1), plan, previous_plan, reason
  FROM public.take_plan_changes() WHERE user_id::text LIKE '5b%' ORDER BY 1, 2, 3;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

SELECT is_empty('SELECT * FROM pg_temp.changes()', 'nothing changed yet');

-- A grant.
INSERT INTO public.user_subscriptions (user_id, plan_id, status, updated_at) VALUES
  ('5b000000-0000-4000-8000-000000000001', 'plan_test_small', 'active', now() - interval '20 days');
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('1', 'plan_test_small', NULL::text, 'granted')$$, 'a granted plan starts');
SELECT is_empty('SELECT * FROM pg_temp.changes()', 'and is told once');

-- Another end date or status is not another plan.
UPDATE public.user_subscriptions SET status = 'past_due', current_period_end = now() + interval '5 days'
  WHERE user_id = '5b000000-0000-4000-8000-000000000001';
SELECT is_empty('SELECT * FROM pg_temp.changes()', 'another status or end date is no change of plan');

-- web-admin replaces a plan with two writes: the new one, then the old one.
INSERT INTO public.user_subscriptions (user_id, plan_id, status, updated_at) VALUES
  ('5b000000-0000-4000-8000-000000000001', 'plan_test_big', 'active', now() - interval '10 days');
UPDATE public.user_subscriptions SET status = 'canceled'
  WHERE user_id = '5b000000-0000-4000-8000-000000000001' AND plan_id = 'plan_test_small';
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('1', 'plan_test_big', 'plan_test_small', 'granted')$$, 'another plan is one change, with the one before it');

-- The end date passes. Nothing is written for that: the row stays active.
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 minute'
  WHERE user_id = '5b000000-0000-4000-8000-000000000001' AND plan_id = 'plan_test_big';
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('1', NULL::text, 'plan_test_big', 'expired')$$, 'a plan whose end date passed ends');
SELECT is_empty('SELECT * FROM pg_temp.changes()', 'once');

-- Started and taken back.
UPDATE public.user_subscriptions SET status = 'active', current_period_end = NULL
  WHERE user_id = '5b000000-0000-4000-8000-000000000001' AND plan_id = 'plan_test_big';
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('1', 'plan_test_big', NULL::text, 'granted')$$, 'the same plan can start again');
UPDATE public.user_subscriptions SET status = 'canceled'
  WHERE user_id = '5b000000-0000-4000-8000-000000000001' AND plan_id = 'plan_test_big';
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('1', NULL::text, 'plan_test_big', 'revoked')$$, 'a plan we took back');

-- With a payment provider, for two products.
INSERT INTO public.user_subscriptions (user_id, plan_id, status, stripe_subscription_id, current_period_end) VALUES
  ('5b000000-0000-4000-8000-000000000002', 'plan_test_small', 'active', 'sub_plan_test_1', now() + interval '1 day'),
  ('5b000000-0000-4000-8000-000000000002', 'plan_test_other', 'trialing', 'sub_plan_test_2', now() + interval '1 day');
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('2', 'plan_test_other', NULL::text, 'purchased'), ('2', 'plan_test_small', NULL::text, 'purchased')$$,
  'a bought plan starts, for each product');
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 hour'
  WHERE user_id = '5b000000-0000-4000-8000-000000000002';
SELECT is_empty('SELECT * FROM pg_temp.changes()', 'a renewal that is an hour behind ends nothing');
UPDATE public.user_subscriptions SET status = 'canceled'
  WHERE user_id = '5b000000-0000-4000-8000-000000000002' AND plan_id = 'plan_test_small';
SELECT results_eq('SELECT * FROM pg_temp.changes()',
  $$VALUES ('2', NULL::text, 'plan_test_small', 'canceled')$$, 'a bought plan ends when the provider says so');

SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT * FROM public.take_plan_changes()', '42501', NULL, 'a signed-in user can''t take the changes');
SELECT throws_ok('SELECT 1 FROM public.reported_plans', '42501', NULL, 'or read what was told');
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT * FROM public.take_plan_changes()', '42501', NULL, 'nor can a visitor');

SELECT * FROM finish();
ROLLBACK;
