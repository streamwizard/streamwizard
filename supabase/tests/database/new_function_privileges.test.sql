-- A new function starts with EXECUTE for its owner and, in public, the service
-- role; every other role is granted by name (20270118100200).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

CREATE FUNCTION public.default_privileges_probe_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1';
SELECT ok(NOT has_function_privilege('public', 'public.default_privileges_probe_fn()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.default_privileges_probe_fn()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.default_privileges_probe_fn()', 'EXECUTE'),
  'a new function gives PUBLIC, anon and authenticated no EXECUTE by default');
SELECT ok(has_function_privilege('service_role', 'public.default_privileges_probe_fn()', 'EXECUTE'),
  'the service role still gets new functions in public by default');

CREATE SCHEMA default_privileges_probe;
CREATE FUNCTION default_privileges_probe.fn() RETURNS integer LANGUAGE sql AS 'SELECT 1';
SELECT ok(NOT has_function_privilege('public', 'default_privileges_probe.fn()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'default_privileges_probe.fn()', 'EXECUTE'),
  'a new function in another schema gives PUBLIC no EXECUTE by default');

GRANT EXECUTE ON FUNCTION public.default_privileges_probe_fn() TO authenticated;
SELECT ok(has_function_privilege('authenticated', 'public.default_privileges_probe_fn()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.default_privileges_probe_fn()', 'EXECUTE'),
  'a grant by name reaches that role only');

-- A helper the test itself makes follows the same rule.
CREATE FUNCTION pg_temp.probe() RETURNS integer LANGUAGE sql AS 'SELECT 1';
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT pg_temp.probe()', '42501', NULL, 'a temporary function is not callable by another role until granted');
RESET ROLE;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;
SET LOCAL ROLE authenticated;
SELECT is(pg_temp.probe(), 1, 'a granted temporary function is callable');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
