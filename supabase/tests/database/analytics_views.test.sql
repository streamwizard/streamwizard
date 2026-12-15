-- The analytics schema the PostHog warehouse reads: only analytics_reader can
-- read it, it gets no table underneath, and the account views leave personal
-- columns behind.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(16);

-- Nobody from the API can reach the schema ------------------------------------
SELECT ok(NOT has_schema_privilege('anon', 'analytics', 'USAGE'), 'anon has no usage on analytics');
SELECT ok(NOT has_schema_privilege('authenticated', 'analytics', 'USAGE'), 'authenticated has no usage on analytics');

-- The reader gets the views ----------------------------------------------------
SELECT ok(has_table_privilege('analytics_reader', 'analytics.users', 'SELECT'), 'reader can read analytics.users');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.user_subscriptions', 'SELECT'), 'reader can read analytics.user_subscriptions');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.plans', 'SELECT'), 'reader can read analytics.plans');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.products', 'SELECT'), 'reader can read analytics.products');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.user_onboarding', 'SELECT'), 'reader can read analytics.user_onboarding');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.twitch_accounts', 'SELECT'), 'reader can read analytics.twitch_accounts');

-- ...and never the tables behind them -----------------------------------------
SELECT ok(NOT has_table_privilege('analytics_reader', 'public.users', 'SELECT'), 'reader cannot read public.users');
SELECT ok(NOT has_table_privilege('analytics_reader', 'public.user_subscriptions', 'SELECT'), 'reader cannot read public.user_subscriptions');
SELECT ok(NOT has_table_privilege('analytics_reader', 'public.integrations_twitch', 'SELECT'), 'reader cannot read public.integrations_twitch');

-- Personal columns stay behind --------------------------------------------------
SELECT hasnt_column('analytics', 'users', 'email', 'analytics.users has no email');
SELECT hasnt_column('analytics', 'users', 'name', 'analytics.users has no name');
SELECT hasnt_column('analytics', 'user_subscriptions', 'stripe_customer_id', 'analytics.user_subscriptions has no Stripe customer id');
SELECT hasnt_column('analytics', 'user_subscriptions', 'grant_note', 'analytics.user_subscriptions has no admin note');
SELECT hasnt_column('analytics', 'twitch_accounts', 'twitch_username', 'analytics.twitch_accounts has no Twitch login');

SELECT * FROM finish();
ROLLBACK;
