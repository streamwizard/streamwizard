-- The first OBS node migration inserted one placeholder row, "default-node",
-- from before nodes registered themselves through the claim flow. It has no
-- address, so no instance can run on it.
--
-- Remove it only where it is still that untouched placeholder: never claimed
-- (no hostname, no tailnet address, no API key) and with no instances. A row
-- with this name that has since become a real node is left as it is.
DELETE FROM public.obs_nodes AS n
WHERE n.name = 'default-node'
  AND NULLIF(btrim(n.api_url), '') IS NULL
  AND n.tailscale_ip IS NULL
  AND n.hostname IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.obs_instances AS i WHERE i.node_id = n.id)
  AND NOT EXISTS (SELECT 1 FROM public.obs_node_api_keys AS k WHERE k.node_id = n.id);
