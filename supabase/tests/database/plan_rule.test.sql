-- public.plan_counts() is the one rule for "has a plan" (20270226100000), and
-- every function and view that asks gives its answer. plan-rule.test.ts in
-- packages/supabase reads the rows of plan_cases from this file and runs the
-- same rule in TypeScript on them: keep one row per line, in this shape.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

CREATE TEMP TABLE plan_cases (name text, status text, ends_in interval, counts boolean, may_start boolean) ON COMMIT DROP;
INSERT INTO plan_cases (name, status, ends_in, counts, may_start) VALUES
  ('active, no end date',            'active',   NULL,        true,  true),
  ('active, ends next month',        'active',   '30 days',   true,  true),
  ('active, ends later today',       'active',   '1 minute',  true,  true),
  ('active, ends right now',         'active',   '0 days',    false, false),
  ('active, ended earlier today',    'active',   '-1 minute', false, false),
  ('active, ended yesterday',        'active',   '-1 days',   false, false),
  ('on trial, no end date',          'trialing', NULL,        true,  true),
  ('on trial, ended yesterday',      'trialing', '-1 days',   false, false),
  ('past due, ends next month',      'past_due', '30 days',   true,  false),
  ('past due, ended yesterday',      'past_due', '-1 days',   false, false),
  ('canceled, period still running', 'canceled', '30 days',   false, false),
  ('revoked, no end date',           'canceled', NULL,        false, false),
  ('never started',                  'inactive', NULL,        false, false);

ALTER TABLE plan_cases ADD COLUMN user_id uuid NOT NULL DEFAULT gen_random_uuid();
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  SELECT user_id, user_id || '@test.local', '{"provider":"email"}', '{}' FROM plan_cases;
INSERT INTO public.products (id, name) VALUES ('plan_rule_test', 'Plan rule test');
INSERT INTO public.plans (id, product_id, name) VALUES ('plan_rule_test_pro', 'plan_rule_test', 'Pro');
INSERT INTO public.workflow_plan_limits (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
  VALUES ('plan_rule_test_pro', 'plan_rule_test_pro', 50, 60, 300, 30);
INSERT INTO public.discord_plan_limits (id, plan_id, max_servers, max_alert_targets, max_clip_rules, max_reward_roles,
    max_ticket_panels, max_voice_hubs, max_messages, max_message_schedules, max_stat_channels, max_commands, max_invite_extras)
  VALUES ('plan_rule_test_pro', 'plan_rule_test_pro', 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50);
INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
  SELECT user_id, 'plan_rule_test_pro', status, now() + ends_in FROM plan_cases;
INSERT INTO public.workflows (user_id, name) SELECT user_id, 'Plan rule test' FROM plan_cases;

-- What the caller of a function that reads the session gets, per user.
CREATE FUNCTION pg_temp.sign_in(p_user uuid) RETURNS void LANGUAGE sql AS
  $$SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)$$;
CREATE FUNCTION pg_temp.checked(p_user uuid) RETURNS boolean LANGUAGE plpgsql AS
  $$BEGIN PERFORM pg_temp.sign_in(p_user); RETURN public.check_product_access('plan_rule_test'); END$$;
CREATE FUNCTION pg_temp.access(p_user uuid) RETURNS TABLE (can_access boolean, can_interact boolean) LANGUAGE plpgsql AS
  $$BEGIN PERFORM pg_temp.sign_in(p_user);
    RETURN QUERY SELECT coalesce(bool_or(a.can_access), false), coalesce(bool_or(a.can_interact), false)
      FROM public.get_product_access('plan_rule_test') a; END$$;

SELECT results_eq(
  'SELECT name, public.plan_counts(status, now() + ends_in) FROM plan_cases ORDER BY name',
  'SELECT name, counts FROM plan_cases ORDER BY name', 'plan_counts');
SELECT results_eq(
  'SELECT name, pg_temp.checked(user_id) FROM plan_cases ORDER BY name',
  'SELECT name, counts FROM plan_cases ORDER BY name', 'check_product_access');
SELECT results_eq(
  'SELECT name, a.can_access, a.can_interact FROM plan_cases, pg_temp.access(user_id) a ORDER BY name',
  'SELECT name, counts, may_start FROM plan_cases ORDER BY name', 'get_product_access, and past due may not start anything');
SELECT results_eq(
  'SELECT name, public.account_has_plan(user_id) FROM plan_cases ORDER BY name',
  'SELECT name, counts FROM plan_cases ORDER BY name', 'account_has_plan');
SELECT results_eq(
  $$SELECT name, (public.workflow_limits_for_user(user_id)).id = 'plan_rule_test_pro' FROM plan_cases ORDER BY name$$,
  'SELECT name, counts FROM plan_cases ORDER BY name', 'workflow_limits_for_user');
SELECT results_eq(
  $$SELECT name, (public.discord_limits_for_user(user_id)).id = 'plan_rule_test_pro' FROM plan_cases ORDER BY name$$,
  'SELECT name, counts FROM plan_cases ORDER BY name', 'discord_limits_for_user');

GRANT analytics_reader TO postgres WITH SET TRUE;
GRANT USAGE ON SCHEMA extensions TO analytics_reader;
GRANT SELECT ON plan_cases TO analytics_reader;
SET LOCAL ROLE analytics_reader;
SELECT results_eq(
  'SELECT c.name, u.max_workflows = 50 FROM plan_cases c JOIN analytics.workflow_usage u USING (user_id) ORDER BY c.name',
  'SELECT name, counts FROM plan_cases ORDER BY name', 'analytics.workflow_usage, read as the reader');
RESET ROLE;

-- Two places look at the date differently, on purpose ----------------------------

UPDATE public.user_subscriptions SET stripe_subscription_id = 'sub_' || user_id WHERE plan_id = 'plan_rule_test_pro';
SELECT results_eq(
  'SELECT name, public.account_has_plan(user_id) FROM plan_cases ORDER BY name',
  $$SELECT name, status IN ('active', 'trialing', 'past_due') FROM plan_cases ORDER BY name$$,
  'before an account is deleted, a Stripe subscription counts on its status');

UPDATE public.workflow_plan_limits SET max_workflows = 0 WHERE id = 'free';
UPDATE public.workflows w SET current_version = 1, enabled = true FROM plan_cases c WHERE c.user_id = w.user_id AND c.counts;
SELECT is((SELECT count(*)::int FROM public.workflows w JOIN plan_cases c USING (user_id) WHERE w.enabled),
  (SELECT count(*)::int FROM plan_cases WHERE counts), 'with a plan, a workflow can be on');
UPDATE public.user_subscriptions SET current_period_end = now() - interval '1 day' WHERE plan_id = 'plan_rule_test_pro' AND status <> 'past_due';
SELECT public.switch_off_workflows_over_limit() \gset ignored_
SELECT is((SELECT count(*)::int FROM public.workflows w JOIN plan_cases c USING (user_id) WHERE w.enabled),
  (SELECT count(*)::int FROM plan_cases WHERE counts), 'a workflow stays on for 2 days after the plan ends');
UPDATE public.user_subscriptions SET current_period_end = now() - interval '3 days' WHERE plan_id = 'plan_rule_test_pro' AND status <> 'past_due';
SELECT public.switch_off_workflows_over_limit() \gset ignored_
SELECT set_eq(
  'SELECT c.name FROM public.workflows w JOIN plan_cases c USING (user_id) WHERE w.enabled',
  ARRAY['past due, ends next month'], 'and goes off after that, but not for a plan that still counts');

-- Who may call the rule ----------------------------------------------------------

SELECT ok(NOT has_function_privilege('anon', 'public.plan_counts(text, timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.plan_counts(text, timestamptz)', 'EXECUTE'),
  'the browser roles get their answer from the functions above');
SELECT ok(has_function_privilege('service_role', 'public.plan_counts(text, timestamptz)', 'EXECUTE')
    AND has_function_privilege('analytics_reader', 'public.plan_counts(text, timestamptz)', 'EXECUTE'),
  'the service role and the analytics reader may call it');

SELECT * FROM finish();
ROLLBACK;
