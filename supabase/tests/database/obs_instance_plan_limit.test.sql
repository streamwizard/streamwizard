-- A new Cloud OBS instance is held to max_instances of the plan it is launched
-- under (20261231130000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(12);

-- Fixtures: three owners, a one-instance plan, a two-instance plan and a plan without a limit
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5b100000-0000-4000-8000-0000000000a1', 'sw-limit-a@test.local', '{"provider":"email"}', '{}'),
  ('5b100000-0000-4000-8000-0000000000b1', 'sw-limit-b@test.local', '{"provider":"email"}', '{}'),
  ('5b100000-0000-4000-8000-0000000000c1', 'sw-limit-c@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.products (id, name) VALUES ('sw_limit_product', 'Limit test product');
INSERT INTO public.plans (id, product_id, name, limits) VALUES
  ('sw_limit_one', 'sw_limit_product', 'One instance', '{"max_instances": 1}'),
  ('sw_limit_two', 'sw_limit_product', 'Two instances', '{"max_instances": 2}'),
  ('sw_limit_none', 'sw_limit_product', 'No limit named', '{}');
INSERT INTO public.user_subscriptions (id, user_id, plan_id, status) VALUES
  ('5b100000-0000-4000-8000-0000000000a2', '5b100000-0000-4000-8000-0000000000a1', 'sw_limit_one', 'active'),
  ('5b100000-0000-4000-8000-0000000000b2', '5b100000-0000-4000-8000-0000000000b1', 'sw_limit_two', 'active'),
  ('5b100000-0000-4000-8000-0000000000c2', '5b100000-0000-4000-8000-0000000000c1', 'sw_limit_none', 'active');
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES
  ('5b100000-0000-4000-8000-0000000000d1', 'sw-limit-node', 8);

CREATE FUNCTION pg_temp.launch(p_user uuid, p_subscription uuid, p_name text, p_status text DEFAULT 'creating')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.obs_instances (user_id, node_id, subscription_id, container_name, resolution, status,
    vram_allocated_mb, memory_mb, cpu_quota, shm_size)
  VALUES (p_user, '5b100000-0000-4000-8000-0000000000d1', p_subscription, p_name, '1280x720', p_status, 512, 2048, 1, '1g');
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.enforce_obs_instance_plan_limit()'::regprocedure),
  'the limit check is security invoker');
SELECT ok(NOT has_table_privilege('authenticated', 'public.obs_instances', 'INSERT')
    AND NOT has_table_privilege('anon', 'public.obs_instances', 'INSERT'),
  'only the server inserts instances');

-- The server, as rest-api stores a launch ---------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';

SELECT lives_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000a1', '5b100000-0000-4000-8000-0000000000a2', 'sw-limit-a1')$$,
  'a one-instance plan launches its first instance');
SELECT throws_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000a1', '5b100000-0000-4000-8000-0000000000a2', 'sw-limit-a2')$$,
  'P0001', 'obs_instance_limit_reached', 'a one-instance plan refuses a second instance');
SELECT lives_ok($$UPDATE public.obs_instances SET status = 'stopped' WHERE container_name = 'sw-limit-a1'$$,
  'the instance can be stopped');
SELECT throws_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000a1', '5b100000-0000-4000-8000-0000000000a2', 'sw-limit-a3')$$,
  'P0001', 'obs_instance_limit_reached', 'a stopped instance still counts');
SELECT lives_ok($$DELETE FROM public.obs_instances WHERE container_name = 'sw-limit-a1'$$,
  'the instance can be deleted');
SELECT lives_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000a1', '5b100000-0000-4000-8000-0000000000a2', 'sw-limit-a4')$$,
  'and a new one launched in its place');

SELECT lives_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000b1', '5b100000-0000-4000-8000-0000000000b2', 'sw-limit-b1');
                  SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000b1', '5b100000-0000-4000-8000-0000000000b2', 'sw-limit-b2')$$,
  'a two-instance plan launches two, and one owner''s instances do not count against another''s');
SELECT throws_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000b1', '5b100000-0000-4000-8000-0000000000b2', 'sw-limit-b3')$$,
  'P0001', 'obs_instance_limit_reached', 'a two-instance plan refuses a third');

SELECT lives_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000c1', '5b100000-0000-4000-8000-0000000000c2', 'sw-limit-c1');
                  SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000c1', '5b100000-0000-4000-8000-0000000000c2', 'sw-limit-c2')$$,
  'a plan that names no limit is not held to one');
SELECT lives_ok($$SELECT pg_temp.launch('5b100000-0000-4000-8000-0000000000c1', NULL, 'sw-limit-c3')$$,
  'a row without a subscription is not counted against a limit');

SELECT * FROM finish();
ROLLBACK;
