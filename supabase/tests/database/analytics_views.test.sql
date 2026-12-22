-- The analytics schema the PostHog warehouse reads: only analytics_reader can
-- read it, it gets no table underneath, the account views leave personal
-- columns behind, and an account in analytics_opt_outs drops out of the views.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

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

-- The opt-out list is service role only ----------------------------------------
SELECT ok(NOT has_table_privilege('anon', 'public.analytics_opt_outs', 'SELECT'), 'anon cannot read the opt-out list');
SELECT ok(NOT has_table_privilege('authenticated', 'public.analytics_opt_outs', 'SELECT'), 'authenticated cannot read the opt-out list');
SELECT ok(NOT has_table_privilege('authenticated', 'public.analytics_opt_outs', 'INSERT'), 'authenticated cannot add to the opt-out list');
SELECT ok(NOT has_table_privilege('analytics_reader', 'public.analytics_opt_outs', 'SELECT'), 'reader cannot read the opt-out list');

-- An account that objected drops out ---------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('61500000-0000-4000-8000-0000000000a1', 'sw-optout-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9615001001","nickname":"sw_optout_a"}'),
  ('61500000-0000-4000-8000-0000000000b1', 'sw-optout-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9615001002","nickname":"sw_optout_b"}');
INSERT INTO public.overlay_scenes (user_id, name, slug) VALUES
  ('61500000-0000-4000-8000-0000000000a1', 'A scene', 'sw-optout-a-aaaaaaaaaaaaaaaa'),
  ('61500000-0000-4000-8000-0000000000b1', 'B scene', 'sw-optout-b-bbbbbbbbbbbbbbbb');
INSERT INTO public.analytics_opt_outs (user_id) VALUES ('61500000-0000-4000-8000-0000000000b1');

SELECT is((SELECT count(*)::int FROM analytics.users WHERE id = '61500000-0000-4000-8000-0000000000a1'), 1, 'an account that did not object is in analytics.users');
SELECT is((SELECT count(*)::int FROM analytics.users WHERE id = '61500000-0000-4000-8000-0000000000b1'), 0, 'an account that objected is not in analytics.users');
SELECT is((SELECT count(*)::int FROM analytics.overlay_scenes WHERE user_id = '61500000-0000-4000-8000-0000000000b1'), 0, 'its overlays are not in analytics.overlay_scenes');

-- Deleting the account takes its opt-out row with it.
DELETE FROM auth.users WHERE id = '61500000-0000-4000-8000-0000000000b1';
SELECT is((SELECT count(*)::int FROM public.analytics_opt_outs WHERE user_id = '61500000-0000-4000-8000-0000000000b1'), 0, 'the opt-out row goes with the account');

SELECT * FROM finish();
ROLLBACK;
