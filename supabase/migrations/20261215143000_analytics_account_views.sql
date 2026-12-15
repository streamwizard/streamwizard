-- Accounts, plans and onboarding for the PostHog data warehouse.
--
-- Same rules as 20261009120000_analytics_views.sql: owner-rights views in the
-- non-exposed analytics schema, readable only by analytics_reader, each one
-- listing the columns that are safe to leave the database. No email, name,
-- avatar, Twitch login, Stripe ids or admin notes.
--
-- These rows cover every account, whatever its owner answered on the cookie
-- banner (that answer only lives in the browser). That is the same basis as
-- the server-side events: legitimate interest, keyed on the account id, as the
-- privacy policy says. A deleted account leaves these views at once; the
-- warehouse source uses full-refresh syncs so it leaves PostHog's copy on the
-- next sync too.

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
from public.users u;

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
from public.user_subscriptions;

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
from public.user_preferences;

-- Affiliate, partner or neither. No Twitch id, login, email or tokens.
create or replace view analytics.twitch_accounts
with (security_invoker = false) as
select user_id, broadcaster_type, created_at
from public.integrations_twitch;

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
