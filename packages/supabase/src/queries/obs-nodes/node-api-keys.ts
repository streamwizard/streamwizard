import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { endOlderNodeKeys, linkNodeByReplacementKey } from "./node-keys";

type DBClient = SupabaseClient<Database>;

// ── Node API keys ────────────────────────────────────────────────────────────

// 'rest_api' — the node's own credential for calling the rest-api (obsNodeAuth).
// 'obs_command' — the key the obs-auto-switcher presents to the node's public
// /obs command route. Kept as distinct rows so a leaked command key can never
// authenticate as the node to the rest-api.
export type NodeApiKeyType = "rest_api" | "obs_command";

export interface EncryptedNodeKey {
  key_ciphertext: string;
  key_iv: string;
  key_tag: string;
}

// A rest_api key is only ever checked by its hash, so it has no encrypted
// copy (one would let TOKEN_ENCRYPTION_KEY rebuild the node's key). An
// obs_command key keeps one: @repo/obs-command (the obs-auto-switcher and the
// workflow engine) decrypts it to call the node.
export type NodeApiKeyFields =
  | { type: "rest_api"; key_hash: string }
  | ({ type: "obs_command"; key_hash: string } & EncryptedNodeKey);

/** Stores a node API key: always its SHA-256 hash (O(1) auth lookup), plus
 *  the AES-256-GCM encrypted form for obs_command keys only. */
export async function insertNodeApiKey(
  client: DBClient,
  nodeId: string,
  fields: NodeApiKeyFields,
): Promise<void> {
  const { error } = await client.from("obs_node_api_keys").insert({ node_id: nodeId, ...fields });
  if (error) throw error;
}

/** Returns the node_id for the given rest-api key hash, or null when there is
 *  no such key or its node is not linked (pending, offline or disabled).
 *  Used by obsNodeAuth middleware on every authenticated node request. Scoped to
 *  type='rest_api' so an obs_command key can never authenticate as a node.
 *  A replacement key takes over here, see node-keys.ts.
 *  Throws on a failed read: null is cached and answered as a wrong key. */
export async function lookupNodeByApiKeyHash(
  client: DBClient,
  keyHash: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("obs_node_api_keys")
    .select("node_id, created_at, obs_nodes!inner(status)")
    .eq("key_hash", keyHash)
    .eq("type", "rest_api")
    .eq("obs_nodes.status", "linked")
    .maybeSingle();
  if (error) throw error;
  if (!data) return linkNodeByReplacementKey(client, "obs", keyHash);
  await endOlderNodeKeys(client, "obs", data.node_id, data.created_at);
  return data.node_id;
}

/** The node's obs_command key hash, handed to the node via GET /api/obs-nodes/me
 *  so it can validate the switcher's Bearer without ever holding the plaintext. Throws on a failed read. */
export async function getNodeCommandKeyHash(client: DBClient, nodeId: string): Promise<string | null> {
  const { data, error } = await client
    .from("obs_node_api_keys")
    .select("key_hash")
    .eq("node_id", nodeId)
    .eq("type", "obs_command")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.key_hash ?? null;
}

/** The node's obs_command key in encrypted form, read by the obs-auto-switcher
 *  (service role) and decrypted to the Bearer it sends to the node's /obs route. Throws on a failed read. */
export async function getNodeCommandKeyEncrypted(client: DBClient, nodeId: string): Promise<EncryptedNodeKey | null> {
  const { data, error } = await client
    .from("obs_node_api_keys")
    .select("key_ciphertext, key_iv, key_tag")
    .eq("node_id", nodeId)
    .eq("type", "obs_command")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.key_ciphertext || !data.key_iv || !data.key_tag) return null;
  return { key_ciphertext: data.key_ciphertext, key_iv: data.key_iv, key_tag: data.key_tag };
}
