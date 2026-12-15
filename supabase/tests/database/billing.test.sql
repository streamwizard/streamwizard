-- Stripe billing tables (20261215150000): users read only their own customer
-- and usage rows, the price catalog is readable, webhook events are service
-- role only, and a subscription is a grant or a Stripe subscription, not both.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(27);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5b000000-0000-4000-8000-0000000000a1', 'billing-a@test.local', '{"provider":"email"}', '{}'),
  ('5b000000-0000-4000-8000-0000000000b1', 'billing-b@test.local', '{"provider":"email"}', '{}');

INSERT INTO public.billing_customers (user_id, stripe_customer_id) VALUES
  ('5b000000-0000-4000-8000-0000000000a1', 'cus_test_a'),
  ('5b000000-0000-4000-8000-0000000000b1', 'cus_test_b');

INSERT INTO public.plan_prices (plan_id, stripe_price_id, lookup_key, billing_interval, unit_amount) VALUES
  ('cloud_obs_720p_30', 'price_test_720_m', 'test_720_monthly', 'month', 1000),
  ('cloud_obs_1080p_30', 'price_test_1080_m', 'test_1080_monthly', 'month', 1500),
  ('cloud_obs_1080p_60', 'price_test_1080_60_m', 'test_1080_60_monthly', 'month', 2000);

INSERT INTO public.billing_usage_reports (user_id, event_name, identifier, value, window_start, window_end) VALUES
  ('5b000000-0000-4000-8000-0000000000a1', 'cloud_obs_bandwidth_gb', 'test-a-1', 1.5, now() - interval '1 hour', now()),
  ('5b000000-0000-4000-8000-0000000000b1', 'cloud_obs_bandwidth_gb', 'test-b-1', 2.0, now() - interval '1 hour', now());

INSERT INTO public.stripe_webhook_events (id, type, livemode) VALUES ('evt_test_1', 'invoice.paid', false);

-- Constraints ------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO public.user_subscriptions (user_id, plan_id, status, stripe_subscription_id, granted_by)
    VALUES ('5b000000-0000-4000-8000-0000000000a1', 'cloud_obs_720p_30', 'active', 'sub_test_x', '5b000000-0000-4000-8000-0000000000b1')$$,
  '23514', NULL, 'a row cannot be both an admin grant and a Stripe subscription');
SELECT throws_ok(
  $$INSERT INTO public.stripe_webhook_events (id, type, livemode) VALUES ('evt_test_1', 'invoice.paid', false)$$,
  '23505', NULL, 'the same Stripe event id is stored once');
SELECT throws_ok(
  $$INSERT INTO public.plan_prices (plan_id, stripe_price_id, lookup_key, billing_interval, unit_amount)
    VALUES ('cloud_obs_720p_30', 'price_test_bad', 'test_bad', 'week', 1000)$$,
  '23514', NULL, 'billing_interval is month or year');
SELECT hasnt_column('public', 'plans', 'stripe_price_id', 'plans.stripe_price_id is gone');
SELECT hasnt_column('public', 'user_subscriptions', 'stripe_customer_id', 'user_subscriptions.stripe_customer_id is gone');

-- Visitors ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT 1 FROM public.billing_customers', '42501', NULL, 'anon cannot read billing customers');
SELECT throws_ok('SELECT 1 FROM public.plan_prices', '42501', NULL, 'anon cannot read plan prices');
RESET ROLE;

-- Signed-in user A ---------------------------------------------------------------
SELECT set_config('request.jwt.claims',
  '{"sub":"5b000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
SELECT results_eq('SELECT stripe_customer_id FROM public.billing_customers', ARRAY['cus_test_a'],
  'a user sees only their own Stripe customer');
SELECT results_eq('SELECT identifier FROM public.billing_usage_reports', ARRAY['test-a-1'],
  'a user sees only their own usage reports');
SELECT isnt_empty($$SELECT 1 FROM public.plan_prices WHERE lookup_key = 'test_720_monthly'$$,
  'a user can read the price catalog');
SELECT throws_ok('SELECT 1 FROM public.stripe_webhook_events', '42501', NULL,
  'a user cannot read webhook events');
SELECT throws_ok(
  $$INSERT INTO public.billing_customers (user_id, stripe_customer_id) VALUES ('5b000000-0000-4000-8000-0000000000a1', 'cus_forged')$$,
  '42501', NULL, 'a user cannot create a billing customer');
SELECT throws_ok($$UPDATE public.plan_prices SET unit_amount = 0$$, '42501', NULL,
  'a user cannot change prices');
SELECT throws_ok($$DELETE FROM public.billing_usage_reports$$, '42501', NULL,
  'a user cannot delete usage reports');
RESET ROLE;

-- sync_stripe_subscription ------------------------------------------------------
SELECT ok(NOT has_function_privilege('authenticated', 'public.sync_stripe_subscription(uuid, text, text, text, timestamptz, boolean, timestamptz, timestamptz)', 'EXECUTE'),
  'authenticated cannot sync subscriptions');
SELECT ok(NOT has_function_privilege('anon', 'public.sync_stripe_subscription(uuid, text, text, text, timestamptz, boolean, timestamptz, timestamptz)', 'EXECUTE'),
  'anon cannot sync subscriptions');

SET LOCAL ROLE service_role;
-- New subscription creates a row on the price's plan.
SELECT lives_ok($$SELECT public.sync_stripe_subscription('5b000000-0000-4000-8000-0000000000a1', 'price_test_720_m', 'sub_test_a',
  'active', now() + interval '30 days', false, NULL, NULL)$$, 'a new Stripe subscription is stored');
SELECT is((SELECT plan_id FROM public.user_subscriptions WHERE stripe_subscription_id = 'sub_test_a'), 'cloud_obs_720p_30',
  'the row is on the plan of the price');
CREATE TEMP TABLE sub_a_id AS SELECT id FROM public.user_subscriptions WHERE stripe_subscription_id = 'sub_test_a';

-- A leftover canceled row on the plan we switch to is removed; the row id stays.
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5b000000-0000-4000-8000-0000000000a1', 'cloud_obs_1080p_30', 'canceled');
SELECT lives_ok($$SELECT public.sync_stripe_subscription('5b000000-0000-4000-8000-0000000000a1', 'price_test_1080_m', 'sub_test_a',
  'active', now() + interval '30 days', true, NULL, NULL)$$, 'a plan switch is stored');
SELECT is((SELECT id FROM public.user_subscriptions WHERE stripe_subscription_id = 'sub_test_a'), (SELECT id FROM sub_a_id),
  'a plan switch keeps the row id (instances stay linked)');
SELECT is((SELECT count(*)::int FROM public.user_subscriptions WHERE user_id = '5b000000-0000-4000-8000-0000000000a1'), 1,
  'the leftover row for the new plan is gone');
SELECT ok((SELECT cancel_at_period_end FROM public.user_subscriptions WHERE stripe_subscription_id = 'sub_test_a'),
  'cancel_at_period_end is stored');

-- A live admin grant on the target plan is never overwritten.
INSERT INTO public.user_subscriptions (user_id, plan_id, status, granted_by) VALUES
  ('5b000000-0000-4000-8000-0000000000b1', 'cloud_obs_1080p_60', 'active', '5b000000-0000-4000-8000-0000000000a1');
SELECT throws_ok($$SELECT public.sync_stripe_subscription('5b000000-0000-4000-8000-0000000000b1', 'price_test_1080_60_m', 'sub_test_b',
  'active', now() + interval '30 days', false, NULL, NULL)$$, '23505', NULL, 'a live admin grant blocks the sync');

-- A subscription id can't move to another user.
SELECT throws_ok($$SELECT public.sync_stripe_subscription('5b000000-0000-4000-8000-0000000000b1', 'price_test_720_m', 'sub_test_a',
  'active', now() + interval '30 days', false, NULL, NULL)$$, '23514', NULL, 'a subscription cannot move to another user');
RESET ROLE;

-- Service role -----------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok($$UPDATE public.stripe_webhook_events SET processed_at = now() WHERE id = 'evt_test_1'$$,
  'the service role marks events processed');
SELECT lives_ok(
  $$INSERT INTO public.billing_customers (user_id, stripe_customer_id) VALUES ('5b000000-0000-4000-8000-0000000000a1', 'cus_test_a2')
    ON CONFLICT (user_id) DO UPDATE SET stripe_customer_id = EXCLUDED.stripe_customer_id$$,
  'the service role upserts a billing customer');
SELECT is((SELECT count(*)::int FROM public.billing_usage_reports), 2, 'the service role reads all usage reports');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
