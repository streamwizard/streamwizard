-- alert_worker_tick_snapshot gives the alert worker the speed of every ingest
-- node's network card (20270313110000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(4);

SELECT ok(NOT has_function_privilege('anon', 'public.alert_worker_tick_snapshot(text, text, integer, text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.alert_worker_tick_snapshot(text, text, integer, text)', 'EXECUTE'),
  'browser roles cannot read the snapshot');

INSERT INTO public.ingest_nodes (name, nic_capacity_mbps) VALUES ('pgtap-fast', 10000), ('pgtap-unset', NULL);

SET LOCAL ROLE service_role;
CREATE TEMP TABLE nodes AS
  SELECT node FROM jsonb_array_elements(public.alert_worker_tick_snapshot('dev', NULL, 60, 'pgtap') -> 'ingest_nodes') AS node;
SELECT is((SELECT node ->> 'nic_capacity_mbps' FROM nodes WHERE node ->> 'name' = 'pgtap-fast'), '10000', 'a node has the speed that was set');
SELECT ok((SELECT node ? 'nic_capacity_mbps' AND node ->> 'nic_capacity_mbps' IS NULL FROM nodes WHERE node ->> 'name' = 'pgtap-unset'),
  'a node without one says so');
RESET ROLE;

SELECT throws_ok($$UPDATE public.ingest_nodes SET nic_capacity_mbps = 0 WHERE name = 'pgtap-fast'$$, '23514', NULL, 'no speed of 0');

SELECT * FROM finish();
ROLLBACK;
