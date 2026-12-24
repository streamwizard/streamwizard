-- take_plan_changes() asks public.plan_counts() (20270226100000) which plans run
-- now, like every other function. Only that condition differs from the version
-- in 20270225110100, and its answers are the same.

create or replace function public.take_plan_changes(p_limit integer default 200)
returns table (user_id uuid, email text, plan text, previous_plan text, reason text)
language plpgsql
set search_path = ''
as $$
begin
  -- One caller at a time. A second one waits, and then sees these as told.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('take_plan_changes', 0));

  return query
  -- The plan each account has now: one per product, picked like
  -- get_product_access picks it. A subscription with a payment provider counts
  -- on its status alone, as in account_has_plan: right after a renewal its
  -- period end can be behind for a moment.
  with running as (
    select distinct on (s.user_id, p.product_id) s.user_id, p.product_id, s.plan_id
    from public.user_subscriptions s
    join public.plans p on p.id = s.plan_id
    where public.plan_counts(s.status, case when s.stripe_subscription_id is null then s.current_period_end end)
    order by
      s.user_id,
      p.product_id,
      case s.status when 'active' then 1 when 'trialing' then 2 else 3 end,
      s.updated_at desc,
      s.plan_id
  ),
  changed as (
    select
      coalesce(r.user_id, t.user_id) as account,
      coalesce(r.product_id, t.product_id) as product,
      r.plan_id as now_on,
      t.plan_id as was_on
    from running r
    full join public.reported_plans t on t.user_id = r.user_id and t.product_id = r.product_id
    where r.plan_id is distinct from t.plan_id
    limit greatest(p_limit, 0)
  ),
  told as (
    insert into public.reported_plans as t (user_id, product_id, plan_id)
    select c.account, c.product, c.now_on from changed c where c.now_on is not null
    on conflict on constraint reported_plans_pkey do update set plan_id = excluded.plan_id
  ),
  ended as (
    delete from public.reported_plans t
    using changed c
    where c.now_on is null and t.user_id = c.account and t.product_id = c.product
  )
  select
    c.account,
    u.email::text,
    c.now_on,
    c.was_on,
    case
      when c.now_on is not null then
        case when new.stripe_subscription_id is null then 'granted' else 'purchased' end
      when old.stripe_subscription_id is not null then 'canceled'
      when old.status in ('active', 'trialing', 'past_due') then 'expired'
      else 'revoked'
    end
  from changed c
  left join public.users u on u.id = c.account
  left join public.user_subscriptions new on new.user_id = c.account and new.plan_id = c.now_on
  left join public.user_subscriptions old on old.user_id = c.account and old.plan_id = c.was_on;
end;
$$;
