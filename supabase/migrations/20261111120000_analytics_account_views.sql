-- Accounts, plans and onboarding for the PostHog data warehouse, and a way
-- for an account to drop out of it.
--
-- Same rules as 20261009120000_analytics_views.sql: owner-rights views in the
-- non-exposed analytics schema, readable only by analytics_reader, each one
-- listing the columns that are safe to leave the database. No email, name,
-- avatar, Twitch login, Stripe ids or admin notes.
--
-- These rows cover every account, whatever its owner answered on the cookie
-- banner (that answer only lives in the browser). That is the same basis as
-- the server-side events: legitimate interest, keyed on the account id, as the
-- privacy policy says. Two things keep it fair:
--   - An account in analytics_opt_outs (someone who objected, GDPR Art. 21)
--     is left out of every view that holds per-account rows.
--   - A deleted account leaves these views at once; the warehouse source runs
--     full-refresh syncs, so it leaves PostHog's copy on the next sync too.

-- Accounts that objected to analytics. Service role only: RLS on, no
-- policies, nothing for anon or authenticated. Admins add a row when someone
-- objects; the row goes with the account when it is deleted.
create table if not exists public.analytics_opt_outs (
  user_id uuid primary key references public.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.analytics_opt_outs enable row level security;
revoke all on public.analytics_opt_outs from anon, authenticated;

-- The views from 20261009120000, with the same columns in the same order, now
-- skipping accounts that opted out.

create or replace view analytics.overlay_scenes
with (security_invoker = false) as
select id, user_id, render_mode, width, height, is_active, is_favourite, created_at, updated_at
from public.overlay_scenes t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.overlay_items
with (security_invoker = false) as
select
  i.id,
  i.scene_id,
  i.type,
  i.is_visible,
  i.is_locked,
  case when i.type = 'custom_widget' then i.config ->> 'widget_id' end as custom_widget_id,
  i.created_at,
  i.updated_at
from public.overlay_items i
join public.overlay_scenes s on s.id = i.scene_id
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = s.user_id);

create or replace view analytics.overlay_widgets
with (security_invoker = false) as
select id, user_id, created_at, updated_at
from public.overlay_widgets t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.clip_folders
with (security_invoker = false) as
select id, user_id, parent_folder_id, created_at, updated_at
from public.clip_folders t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.clip_folder_junction
with (security_invoker = false) as
select id, folder_id, user_id, clip_id, created_at
from public.clip_folder_junction t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.clip_counts
with (security_invoker = false) as
select
  user_id,
  count(*) as clip_count,
  count(*) filter (where is_featured) as featured_clip_count,
  max(created_at) as last_synced_at
from public.clips t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id)
group by user_id;

-- Keyed by Twitch channel, so the account comes from integrations_twitch.
create or replace view analytics.pending_clips
with (security_invoker = false) as
select p.id, p.clip_id, p.broadcaster_id, p.status, p.retry_count, p.created_at, p.last_checked_at
from public.pending_clips p
where not exists (
  select 1
  from public.integrations_twitch it
  join public.analytics_opt_outs o on o.user_id = it.user_id
  where it.twitch_user_id = p.broadcaster_id
);

create or replace view analytics.ingest_sessions
with (security_invoker = false) as
select
  id,
  user_id,
  protocol,
  started_at,
  ended_at,
  last_bitrate_kbps,
  extract(epoch from (ended_at - started_at))::integer as duration_seconds
from public.ingest_sessions t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.obs_instances
with (security_invoker = false) as
select
  id,
  user_id,
  node_id,
  resolution,
  status,
  config_template,
  memory_mb,
  storage_quota_mb,
  used_storage_bytes,
  created_at,
  updated_at
from public.obs_instances t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

create or replace view analytics.user_assets
with (security_invoker = false) as
select id, user_id, kind, mime_type, size_bytes, status, created_at
from public.user_assets t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

-- New views ---------------------------------------------------------------------

-- One row per account: when it was made and whether it is staff. The role
-- comes from user_roles (users.role is on its way out): the highest one an
-- account holds, and 'user' for an account with none or only default_user.
create or replace view analytics.users
with (security_invoker = false) as
select
  u.id,
  coalesce(
    (
      select r.role
      from public.user_roles r
      where r.user_id = u.id and r.role <> 'default_user'
      order by case r.role when 'admin' then 0 else 1 end
      limit 1
    ),
    'user'
  ) as role,
  u.created_at
from public.users u
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = u.id);

-- Which plan each account is on. granted_by only says whether an admin gave
-- it, not who; the note stays behind.
create or replace view analytics.user_subscriptions
with (security_invoker = false) as
select
  id,
  user_id,
  plan_id,
  status,
  granted_by is not null as is_admin_grant,
  current_period_end,
  created_at,
  updated_at
from public.user_subscriptions t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

-- Plans and products hold no account data, so nothing is filtered.
create or replace view analytics.plans
with (security_invoker = false) as
select id, product_id, name, is_active, sort_order, created_at
from public.plans;

create or replace view analytics.products
with (security_invoker = false) as
select id, name, created_at
from public.products;

-- Whether onboarding was finished. The other preferences stay behind.
create or replace view analytics.user_onboarding
with (security_invoker = false) as
select user_id, onboarding_completed, updated_at
from public.user_preferences t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

-- Affiliate, partner or neither. No Twitch id, login, email or tokens.
create or replace view analytics.twitch_accounts
with (security_invoker = false) as
select user_id, broadcaster_type, created_at
from public.integrations_twitch t
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = t.user_id);

-- The default privileges from the first migration already cover these; the
-- explicit grant keeps this file correct on its own.
grant select on
  analytics.users,
  analytics.user_subscriptions,
  analytics.plans,
  analytics.products,
  analytics.user_onboarding,
  analytics.twitch_accounts
to analytics_reader;
