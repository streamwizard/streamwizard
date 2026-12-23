-- Workflows for the PostHog data warehouse: which steps workflows are built
-- from, which steps go together, and how close accounts are to their plan's
-- limits.
--
-- Same rules as 20261009120000_analytics_views.sql and
-- 20261111120000_analytics_account_views.sql: owner-rights views in the
-- non-exposed analytics schema, readable only by analytics_reader, safe
-- columns only, and nothing of an account in analytics_opt_outs.
--
-- A definition holds names, chat texts and a Discord webhook link, so nothing
-- in it leaves as it is. Only a step's type does, and only when it looks like
-- one of ours ("twitch.raid"): an unfinished workflow is stored as it was sent.

-- One row per step of a workflow's current version, its trigger included.
-- `step_no` tells the steps of one workflow apart; it isn't the order they run
-- in, workflow_links has that.
create or replace view analytics.workflow_steps
with (security_invoker = false, security_barrier = true) as
select
  w.id as workflow_id,
  w.user_id,
  n.step_no::integer as step_no,
  n.step ->> 'type' as step_type,
  case
    when n.step ->> 'type' = t.trigger_type then 'trigger'
    when n.step ->> 'type' like 'flow.%' then 'flow'
    else 'action'
  end as kind
from public.workflows w
join public.workflow_revisions r on r.workflow_id = w.id and r.version = w.current_version
left join public.workflow_triggers t on t.workflow_id = w.id
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(r.definition -> 'nodes') = 'array' then r.definition -> 'nodes' else '[]'::jsonb end
) with ordinality as n (step, step_no)
where n.step ->> 'type' ~ '^[a-z]+\.[a-z_]+$'
  and not exists (select 1 from public.analytics_opt_outs o where o.user_id = w.user_id);

-- One row per connection between two steps: what comes after what, and by
-- which way out. A path's own id is left out, so every path is just 'path'.
create or replace view analytics.workflow_links
with (security_invoker = false, security_barrier = true) as
select
  w.id as workflow_id,
  w.user_id,
  types.by_id ->> (e.link ->> 'from') as from_type,
  types.by_id ->> (e.link ->> 'to') as to_type,
  case
    when e.link ->> 'kind' like 'path:%' then 'path'
    when e.link ->> 'kind' in ('next', 'yes', 'no', 'otherwise', 'failed') then e.link ->> 'kind'
  end as way_out
from public.workflows w
join public.workflow_revisions r on r.workflow_id = w.id and r.version = w.current_version
-- Every step's type under its id, to look both ends of a link up in.
cross join lateral (
  select jsonb_object_agg(n.step ->> 'id', n.step ->> 'type') as by_id
  from jsonb_array_elements(
    case when jsonb_typeof(r.definition -> 'nodes') = 'array' then r.definition -> 'nodes' else '[]'::jsonb end
  ) as n (step)
  where n.step ->> 'id' is not null and n.step ->> 'type' ~ '^[a-z]+\.[a-z_]+$'
) types
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(r.definition -> 'edges') = 'array' then r.definition -> 'edges' else '[]'::jsonb end
) as e (link)
where types.by_id ->> (e.link ->> 'from') is not null
  and types.by_id ->> (e.link ->> 'to') is not null
  and not exists (select 1 from public.analytics_opt_outs o where o.user_id = w.user_id);

-- One row per workflow. No name. `step_count` counts like the plan's limit
-- does: without the trigger and End.
create or replace view analytics.workflows
with (security_invoker = false, security_barrier = true) as
select
  w.id,
  w.user_id,
  w.enabled,
  w.off_reason is not distinct from 'plan_limit' as is_off_by_plan,
  (select s.step_type from analytics.workflow_steps s where s.workflow_id = w.id and s.kind = 'trigger' limit 1) as trigger_type,
  (select count(*) from analytics.workflow_steps s where s.workflow_id = w.id and s.kind <> 'trigger' and s.step_type <> 'flow.end')::integer as step_count,
  w.current_version as version,
  w.created_at,
  w.updated_at
from public.workflows w
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = w.user_id);

-- One row per account with a workflow: what it uses next to what its plan
-- allows. The plan is picked like public.workflow_limits_for_user() does; the
-- reader may not call that function, so the rule is written out here.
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
         and s.status in ('active', 'trialing', 'past_due')
         and (s.current_period_end is null or s.current_period_end > now())
     )
  order by (p.id = 'free'), p.max_workflows desc, p.history_retention_days desc
  limit 1
) l;

grant select on
  analytics.workflow_steps,
  analytics.workflow_links,
  analytics.workflows,
  analytics.workflow_usage
to analytics_reader;
