import { supabase } from "@repo/supabase";
import { lookupNodeByApiKeyHash } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { createNodeKeyAuth, createNodeKeyCache } from "@/middleware/node-key-auth";

declare module "hono" {
  interface ContextVariableMap {
    nodeId: string;
  }
}

/** Key hash -> node id, see `createNodeKeyCache` for how long an entry lives. */
const nodeIdByKeyHash = createNodeKeyCache();

export const obsNodeAuthCacheStats = () => nodeIdByKeyHash.stats();

// Authenticates requests from OBS nodes using per-node API keys. The key is
// generated at /claim time; only its SHA-256 hash is stored in obs_node_api_keys.
// The node has to be linked. Sets c.var.nodeId on success so route handlers know which node is calling.
export const obsNodeAuth = createNodeKeyAuth({
  cache: nodeIdByKeyHash,
  lookup: (keyHash) => lookupNodeByApiKeyHash(supabase, keyHash),
  varName: "nodeId",
});
