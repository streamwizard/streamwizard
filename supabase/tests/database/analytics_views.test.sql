-- The analytics schema the PostHog warehouse reads: only analytics_reader can
-- read it, it gets no table underneath, the account views leave personal
-- columns behind, and an account in analytics_opt_outs drops out of the views,
-- whatever the query that reads them adds.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(37);

-- Nobody from the API can reach the schema ------------------------------------
SELECT ok(NOT has_schema_privilege('anon', 'analytics', 'USAGE'), 'anon has no usage on analytics');
SELECT ok(NOT has_schema_privilege('authenticated', 'analytics', 'USAGE'), 'authenticated has no usage on analytics');

-- Every view filters its own rows first, with its owner's rights ----------------
SELECT ok(
  (SELECT count(*) FROM pg_class WHERE relnamespace = 'analytics'::regnamespace AND relkind = 'v') >= 21,
  'the analytics schema holds its views');
SELECT is_empty(
  $$SELECT relname::text FROM pg_class
    WHERE relnamespace = 'analytics'::regnamespace AND relkind = 'v'
      AND NOT coalesce(reloptions, '{}') @> ARRAY['security_barrier=true']$$,
  'every analytics view has security_barrier on');
SELECT is_empty(
  $$SELECT relname::text FROM pg_class
    WHERE relnamespace = 'analytics'::regnamespace AND relkind = 'v'
      AND NOT coalesce(reloptions, '{}') @> ARRAY['security_invoker=false']$$,
  'every analytics view still runs with its owner''s rights');
SELECT is_empty(
  $$SELECT relname::text FROM pg_class
    WHERE relnamespace = 'analytics'::regnamespace AND relkind NOT IN ('v', 'r', 'i', 'S')$$,
  'the analytics schema holds no materialized copies');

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
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('61500000-0000-4000-8000-0000000000a2', '61500000-0000-4000-8000-0000000000a1', 'A scene', 'sw-optout-a-aaaaaaaaaaaaaaaa'),
  ('61500000-0000-4000-8000-0000000000b2', '61500000-0000-4000-8000-0000000000b1', 'B scene', 'sw-optout-b-bbbbbbbbbbbbbbbb');
INSERT INTO public.overlay_items (scene_id) VALUES
  ('61500000-0000-4000-8000-0000000000a2'),
  ('61500000-0000-4000-8000-0000000000b2');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id) VALUES
  ('sw-optout-clip-a', 'A clip', 'a', 'https://clips.test/optout-a', 'a', now(), '61500000-0000-4000-8000-0000000000a1', '9615001001', '9615001001'),
  ('sw-optout-clip-b', 'B clip', 'b', 'https://clips.test/optout-b', 'b', now(), '61500000-0000-4000-8000-0000000000b1', '9615001002', '9615001002');
INSERT INTO public.analytics_opt_outs (user_id) VALUES ('61500000-0000-4000-8000-0000000000b1');

SELECT is((SELECT count(*)::int FROM analytics.users WHERE id = '61500000-0000-4000-8000-0000000000a1'), 1, 'an account that did not object is in analytics.users');
SELECT is((SELECT count(*)::int FROM analytics.users WHERE id = '61500000-0000-4000-8000-0000000000b1'), 0, 'an account that objected is not in analytics.users');
SELECT is((SELECT count(*)::int FROM analytics.overlay_scenes WHERE user_id = '61500000-0000-4000-8000-0000000000b1'), 0, 'its overlays are not in analytics.overlay_scenes');

-- A condition in the reading query never gets a row the view leaves out. The
-- probe is as cheap as a function can be, so the planner would run it first if
-- it were allowed to; it fails the query when it is handed B's account or B's
-- overlay.
CREATE FUNCTION pg_temp.probe(p_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE COST 0.0001 AS $$
BEGIN
  IF p_id IN ('61500000-0000-4000-8000-0000000000b1', '61500000-0000-4000-8000-0000000000b2') THEN
    RAISE EXCEPTION 'the query was handed a row of an account that objected';
  END IF;
  RETURN true;
END;
$$;

SELECT lives_ok($$SELECT count(*) FROM analytics.users WHERE pg_temp.probe(id)$$,
  'a function in the query is not run on analytics.users rows of an account that objected');
SELECT lives_ok($$SELECT count(*) FROM analytics.overlay_scenes WHERE pg_temp.probe(user_id)$$,
  '...nor on its analytics.overlay_scenes rows');
SELECT lives_ok($$SELECT count(*) FROM analytics.overlay_items WHERE pg_temp.probe(scene_id)$$,
  '...nor on its analytics.overlay_items rows, which are filtered through the overlay');
SELECT lives_ok($$SELECT count(*) FROM analytics.twitch_accounts WHERE pg_temp.probe(user_id)$$,
  '...nor on its analytics.twitch_accounts row');
SELECT lives_ok($$SELECT count(*) FROM analytics.clip_counts WHERE pg_temp.probe(user_id)$$,
  '...nor on its clips before analytics.clip_counts adds them up');

-- The same queries still return the account that did not object.
SELECT is((SELECT count(*)::int FROM analytics.users WHERE pg_temp.probe(id) AND id = '61500000-0000-4000-8000-0000000000a1'), 1,
  'the account that did not object is still returned through such a query');
SELECT is((SELECT count(*)::int FROM analytics.overlay_items WHERE pg_temp.probe(scene_id) AND scene_id = '61500000-0000-4000-8000-0000000000a2'), 1,
  'and so is its overlay item');
SELECT is((SELECT count(*)::int FROM analytics.twitch_accounts WHERE pg_temp.probe(user_id) AND user_id = '61500000-0000-4000-8000-0000000000a1'), 1,
  'and its Twitch account row');
SELECT is((SELECT clip_count::int FROM analytics.clip_counts WHERE pg_temp.probe(user_id) AND user_id = '61500000-0000-4000-8000-0000000000a1'), 1,
  'and its clip count');

-- Deleting the account takes its opt-out row with it.
DELETE FROM auth.users WHERE id = '61500000-0000-4000-8000-0000000000b1';
SELECT is((SELECT count(*)::int FROM public.analytics_opt_outs WHERE user_id = '61500000-0000-4000-8000-0000000000b1'), 0, 'the opt-out row goes with the account');

SELECT * FROM finish();
ROLLBACK;
