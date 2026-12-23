-- OBS nodes register through the claim flow; the placeholder row the first
-- node migration inserted is gone (20270117120000).
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(1);

SELECT is_empty(
  $$SELECT n.id FROM public.obs_nodes n
    WHERE n.name = 'default-node'
      AND NULLIF(btrim(n.api_url), '') IS NULL
      AND n.tailscale_ip IS NULL
      AND n.hostname IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.obs_instances i WHERE i.node_id = n.id)
      AND NOT EXISTS (SELECT 1 FROM public.obs_node_api_keys k WHERE k.node_id = n.id)$$,
  'no unclaimed placeholder node is left in the registry');

SELECT * FROM finish();
ROLLBACK;
