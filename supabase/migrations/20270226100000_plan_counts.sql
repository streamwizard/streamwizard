-- One rule for "has a plan". A subscription counts when it is active, on trial
-- or past due, and its period isn't over. An admin's grant keeps its status
-- after the end date, so the date always decides too.
--
-- Everything in the database that asks this now asks public.plan_counts(). The
-- same rule in TypeScript is packages/supabase/src/queries/subscriptions/plan-rule.ts;
-- plan_rule.test.sql and plan-rule.test.ts run both on the same rows. A change,
-- such as a grace period, goes in both places.
--
-- No search_path of its own, on purpose: that lets Postgres put the condition
-- straight into the query that uses it, so the query keeps its plan. It names
-- nothing outside pg_catalog.

CREATE OR REPLACE FUNCTION public.plan_counts(p_status text, p_period_end timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_status IN ('active', 'trialing', 'past_due')
     AND (p_period_end IS NULL OR p_period_end > pg_catalog.now());
$$;
COMMENT ON FUNCTION public.plan_counts(text, timestamptz) IS
  'Whether a subscription with this status and period end counts as a plan. The one rule in SQL; plan-rule.ts holds it for TypeScript.';
REVOKE ALL ON FUNCTION public.plan_counts(text, timestamptz) FROM PUBLIC, anon, authenticated;
-- analytics_reader: a view runs its functions as the reader. It holds no data.
GRANT EXECUTE ON FUNCTION public.plan_counts(text, timestamptz) TO service_role, analytics_reader;

CREATE OR REPLACE FUNCTION public.check_product_access(p_product_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_subscriptions s
    JOIN public.plans p ON s.plan_id = p.id
    WHERE s.user_id = auth.uid()
      AND p.product_id = p_product_id
      AND public.plan_counts(s.status, s.current_period_end)
  );
$$;

-- can_interact: past_due is read-only.
CREATE OR REPLACE FUNCTION public.get_product_access(p_product_id text)
RETURNS TABLE (
  can_access   boolean,
  can_interact boolean,
  status       text,
  plan_id      text,
  plan_name    text,
  limits       jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    true                               AS can_access,
    s.status IN ('active', 'trialing') AS can_interact,
    s.status,
    pl.id   AS plan_id,
    pl.name AS plan_name,
    pl.limits
  FROM public.user_subscriptions s
  JOIN public.plans pl ON s.plan_id = pl.id
  WHERE s.user_id = auth.uid()
    AND pl.product_id = p_product_id
    AND public.plan_counts(s.status, s.current_period_end)
  ORDER BY
    CASE s.status
      WHEN 'active'   THEN 1
      WHEN 'trialing' THEN 2
      ELSE 3
    END
  LIMIT 1;
$$;

-- Used before an account is deleted for being inactive. A Stripe subscription
-- counts on its status alone: right after a renewal its period end can be
-- behind for a moment.
CREATE OR REPLACE FUNCTION public.account_has_plan(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_subscriptions s
    WHERE s.user_id = p_user_id
      AND public.plan_counts(s.status, CASE WHEN s.stripe_subscription_id IS NULL THEN s.current_period_end END)
  );
$$;

CREATE OR REPLACE FUNCTION public.workflow_limits_for_user(p_user_id uuid)
RETURNS public.workflow_plan_limits
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT l.*
  FROM public.workflow_plan_limits l
  WHERE l.id = 'free'
     OR l.plan_id IN (
       SELECT s.plan_id FROM public.user_subscriptions s
       WHERE s.user_id = p_user_id
         AND public.plan_counts(s.status, s.current_period_end)
     )
  ORDER BY (l.id = 'free'), l.max_workflows DESC, l.history_retention_days DESC
  LIMIT 1;
$$;

-- Run by the engine every hour. A plan can also end by date, so there is no
-- one row change to hang this on. Someone whose plan would still count if it
-- ended 2 days later is left alone: a renewal can come in late.
CREATE OR REPLACE FUNCTION public.switch_off_workflows_over_limit()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH ranked AS (
    SELECT w.id, w.user_id, row_number() OVER (PARTITION BY w.user_id ORDER BY w.updated_at DESC, w.id) AS place
    FROM public.workflows w
    WHERE w.enabled
  ), owners AS (
    SELECT r.user_id, (public.workflow_limits_for_user(r.user_id)).max_workflows AS max_on
    FROM ranked r
    GROUP BY r.user_id
    -- Nobody under the smallest plan's limit needs a lookup.
    HAVING count(*) > (SELECT min(l.max_workflows) FROM public.workflow_plan_limits l)
      AND NOT EXISTS (
        SELECT 1 FROM public.user_subscriptions s
        WHERE s.user_id = r.user_id
          AND NOT public.plan_counts(s.status, s.current_period_end)
          AND public.plan_counts(s.status, s.current_period_end + interval '2 days')
      )
  )
  UPDATE public.workflows w
  SET enabled = false, off_reason = 'plan_limit'
  FROM ranked r JOIN owners o ON o.user_id = r.user_id
  WHERE w.id = r.id AND r.place > o.max_on;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- One row per account with a workflow: what it uses next to what its plan
-- allows. The plan is picked like public.workflow_limits_for_user() does; the
-- reader may not call that function, so the choice is written out here.
create or replace view analytics.workflow_usage
with (security_invoker = false, security_barrier = true) as
select
  u.user_id,
  u.workflow_count,
  u.enabled_count,
  l.max_workflows,
  u.largest_step_count,
  l.max_steps_per_workflow
from (
  select
    w.user_id,
    count(*)::integer as workflow_count,
    (count(*) filter (where w.enabled))::integer as enabled_count,
    max(w.step_count) as largest_step_count
  from analytics.workflows w
  group by w.user_id
) u
cross join lateral (
  select p.max_workflows, p.max_steps_per_workflow
  from public.workflow_plan_limits p
  where p.id = 'free'
     or p.plan_id in (
       select s.plan_id
       from public.user_subscriptions s
       where s.user_id = u.user_id
         and public.plan_counts(s.status, s.current_period_end)
     )
  order by (p.id = 'free'), p.max_workflows desc, p.history_retention_days desc
  limit 1
) l;
