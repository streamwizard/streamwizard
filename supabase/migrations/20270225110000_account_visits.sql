-- The last day an account opened the dashboard. The web app reports a visit,
-- and PostHog gets one account_active event a day per account, with the days
-- since the visit before it.
--
-- One row per account, holding a date and nothing else. Accounts that objected
-- to analytics (analytics_opt_outs) get no row. The row goes with the account.

-- Service role only: RLS on, no policies, no grants to anon or authenticated.
create table if not exists public.account_visits (
  user_id uuid primary key references public.users (id) on delete cascade,
  last_visit_on date not null
);

alter table public.account_visits enable row level security;
revoke all on public.account_visits from anon, authenticated;

-- Counts a visit today (UTC). Returns one row for the first visit of the day,
-- with the days since the one before it (null for the first ever), and no row
-- when today was already counted: a second tab, another server, or both at the
-- same moment.
create or replace function public.count_account_visit(p_user_id uuid)
returns table (days_since_last_visit integer)
language plpgsql
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_previous date;
begin
  if exists (select 1 from public.analytics_opt_outs o where o.user_id = p_user_id) then
    delete from public.account_visits v where v.user_id = p_user_id;
    return;
  end if;

  insert into public.account_visits (user_id, last_visit_on)
  values (p_user_id, v_today)
  on conflict (user_id) do nothing;
  if found then
    return query select null::integer;
    return;
  end if;

  -- The lock makes a second call at the same moment wait and then read today.
  select v.last_visit_on into v_previous
  from public.account_visits v
  where v.user_id = p_user_id
  for update;
  if v_previous is null or v_previous >= v_today then
    return;
  end if;

  update public.account_visits v set last_visit_on = v_today where v.user_id = p_user_id;
  return query select v_today - v_previous;
end;
$$;

revoke execute on function public.count_account_visit(uuid) from public, anon, authenticated;
grant execute on function public.count_account_visit(uuid) to service_role;
