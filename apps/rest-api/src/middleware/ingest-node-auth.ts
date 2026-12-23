import { supabase } from "@repo/supabase";
import { lookupIngestNodeByApiKeyHash } from "@repo/supabase/queries/ingest/nodes";
import { createNodeKeyAuth, createNodeKeyCache } from "@/middleware/node-key-auth";

declare module "hono" {
  interface ContextVariableMap {
    ingestNodeId: string;
  }
}

/** Key hash -> ingest node id. Its own instance, so the OBS and ingest key
 *  spaces can never collide. */
const ingestNodeIdByKeyHash = createNodeKeyCache();

export const ingestNodeAuthCacheStats = () => ingestNodeIdByKeyHash.stats();

// Authenticates requests from ingest nodes using per-node API keys. The key is
// generated at /claim time; only its SHA-256 hash is stored in ingest_node_api_keys.
// The node has to be linked. Sets c.var.ingestNodeId on success so route handlers know which node is calling.
export const ingestNodeAuth = createNodeKeyAuth({
  cache: ingestNodeIdByKeyHash,
  lookup: (keyHash) => lookupIngestNodeByApiKeyHash(supabase, keyHash),
  varName: "ingestNodeId",
});
