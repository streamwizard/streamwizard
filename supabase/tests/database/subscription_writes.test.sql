-- user_subscriptions: a user reads their own plan, a strong-session admin reads
-- every plan, and only the server grants, changes or revokes one (20261231160000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5a200000-0000-4000-8000-0000000000a1', 'sw-subs-a@test.local', '{"provider":"email"}', '{}'),
  ('5a200000-0000-4000-8000-0000000000b1', 'sw-subs-b@test.local', '{"provider":"email"}', '{}'),
  ('5a200000-0000-4000-8000-0000000000c1', 'sw-subs-admin@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('5a200000-0000-4000-8000-0000000000c1', 'admin');
INSERT INTO public.products (id, name) VALUES ('sw_subs_product', 'Subscription test product');
INSERT INTO public.plans (id, product_id, name) VALUES ('sw_subs_plan', 'sw_subs_product', 'Subscription test plan');
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5a200000-0000-4000-8000-0000000000a1', 'sw_subs_plan', 'past_due'),
  ('5a200000-0000-4000-8000-0000000000b1', 'sw_subs_plan', 'active');

SELECT ok(NOT has_table_privilege('authenticated', 'public.user_subscriptions', 'INSERT, UPDATE, DELETE'),
  'signed-in users hold no write privilege on user_subscriptions');
SELECT ok(NOT has_table_privilege('anon', 'public.user_subscriptions', 'SELECT, INSERT, UPDATE, DELETE'),
  'anon holds no privilege on user_subscriptions');
SELECT is_empty($$SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'user_subscriptions' AND cmd <> 'SELECT'$$,
  'user_subscriptions has no write policy');

-- User A (past_due) ------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5a200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq($$SELECT status FROM public.user_subscriptions WHERE plan_id = 'sw_subs_plan'$$, ARRAY['past_due'],
  'a user reads their own subscription and no one else''s');
SELECT results_eq($$SELECT can_access::text || '/' || can_interact::text || '/' || status FROM public.get_product_access('sw_subs_product')$$,
  ARRAY['true/false/past_due'], 'the access lookup still answers for the signed-in user');
SELECT throws_ok($$UPDATE public.user_subscriptions SET status = 'active'$$,
  '42501', NULL, 'a user cannot change their own subscription');
SELECT throws_ok(
  $$INSERT INTO public.user_subscriptions (user_id, plan_id, status)
    VALUES ('5a200000-0000-4000-8000-0000000000a1', 'sw_subs_plan', 'active')$$,
  '42501', NULL, 'a user cannot give themselves a plan');
SELECT throws_ok($$DELETE FROM public.user_subscriptions$$,
  '42501', NULL, 'a user cannot delete a subscription');

-- A strong-session admin, and the same admin without the second factor ------------------------
-- The session carries the TOTP entry an aal2 token has, verified just now.
DO $claims$ BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'sub', '5a200000-0000-4000-8000-0000000000c1', 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', floor(extract(epoch FROM now()))))
  )::text, true);
END $claims$;

SELECT results_eq($$SELECT status FROM public.user_subscriptions WHERE plan_id = 'sw_subs_plan' ORDER BY status$$,
  ARRAY['active', 'past_due'], 'a strong-session admin reads every subscription');
SELECT throws_ok(
  $$INSERT INTO public.user_subscriptions (user_id, plan_id, status)
    VALUES ('5a200000-0000-4000-8000-0000000000c1', 'sw_subs_plan', 'active')$$,
  '42501', NULL, 'an admin session cannot grant a plan directly');
SELECT throws_ok($$UPDATE public.user_subscriptions SET status = 'active'$$,
  '42501', NULL, 'an admin session cannot change a plan directly');
SELECT throws_ok($$DELETE FROM public.user_subscriptions$$,
  '42501', NULL, 'an admin session cannot delete a plan directly');

SET LOCAL "request.jwt.claims" TO '{"sub":"5a200000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.user_subscriptions WHERE plan_id = 'sw_subs_plan'$$,
  'an admin without the second factor reads no one else''s subscription');

-- Signed out -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok($$SELECT 1 FROM public.user_subscriptions$$, '42501', NULL, 'anon cannot read subscriptions');

-- The server, as web-admin's grant actions run ------------------------------------------------
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';

SELECT lives_ok(
  $$INSERT INTO public.user_subscriptions (user_id, plan_id, status, granted_by)
    VALUES ('5a200000-0000-4000-8000-0000000000c1', 'sw_subs_plan', 'active', '5a200000-0000-4000-8000-0000000000c1')$$,
  'the server grants a plan');
SELECT lives_ok($$UPDATE public.user_subscriptions SET status = 'active' WHERE user_id = '5a200000-0000-4000-8000-0000000000a1'$$,
  'the server changes a plan');
SELECT lives_ok($$DELETE FROM public.user_subscriptions WHERE user_id = '5a200000-0000-4000-8000-0000000000c1'$$,
  'the server removes a plan');

SELECT * FROM finish();
ROLLBACK;
