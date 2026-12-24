import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "../../types/supabase";
import { revokeCloudPluginTokensOfNode } from "../obs-plugin/cloud-plugin-tokens";

type DBClient = SupabaseClient<Database>;

/**
 * Revoking and replacing the key a node signs in to rest-api with, for OBS and
 * ingest nodes alike.
 *
 * A replacement gets a row next to the key in use, so the node keeps working
 * until someone puts the new key on it. The first time rest-api sees the new
 * one, the older one ends. So the oldest key of a node is the one in use, and
 * a newer one still waits.
 *
 * A revoked node is `disabled` and has no keys. A replacement makes it
 * `pending`, and the first use of that key `linked` again: until then nothing
 * is sent to a node that can't sign in. The plugin tokens an OBS node got with
 * its key work without the key, so a revoke ends them as well.
 */
export type KeyedNode = "obs" | "ingest";

const TABLES = {
  obs: { nodes: "obs_nodes", keys: "obs_node_api_keys" },
  ingest: { nodes: "ingest_nodes", keys: "ingest_node_api_keys" },
} as const;

/** The keys a node signs in with. The OBS table also has obs_command keys, which it doesn't. */
const signInKeys = (kind: KeyedNode, nodeId?: string) => ({
  ...(nodeId ? { node_id: nodeId } : {}),
  ...(kind === "obs" ? { type: "rest_api" } : {}),
});

export interface NodeKeyState {
  /** When the key in use was made. For a `pending` node: the one it still has to use. */
  since: string;
  /** A replacement exists that the node hasn't used yet. */
  replacementWaits: boolean;
}

/** Per node id, for every node that has a key. */
export async function listNodeKeyStates(client: DBClient, kind: KeyedNode): Promise<Record<string, NodeKeyState>> {
  const { data, error } = await client
    .from(TABLES[kind].keys)
    .select("node_id, created_at")
    .match(signInKeys(kind))
    .order("created_at", { ascending: true });
  if (error) throw error;
  const states: Record<string, NodeKeyState> = {};
  for (const { node_id, created_at } of data) {
    const known = states[node_id];
    if (known) known.replacementWaits = true;
    else states[node_id] = { since: created_at, replacementWaits: false };
  }
  return states;
}

/** Ends every key of a node, and an OBS node's plugin tokens, and takes it out of use. False when there is no such node. */
export async function revokeNodeKeys(client: DBClient, kind: KeyedNode, nodeId: string): Promise<boolean> {
  // The status first: it refuses the keys by itself, so a delete that fails leaves nothing open.
  const nodes =
    kind === "obs"
      ? client.from("obs_nodes").update({ status: "disabled" })
      : client.from("ingest_nodes").update({ status: "disabled", ready_at: null });
  const { data, error } = await nodes.eq("id", nodeId).select("id").maybeSingle();
  if (error) throw error;
  if (!data) return false;
  if (kind === "obs") await revokeCloudPluginTokensOfNode(client, nodeId);
  await deleteKeys(client, kind, nodeId);
  return true;
}

async function deleteKeys(client: DBClient, kind: KeyedNode, nodeId: string): Promise<void> {
  const { error } = await client.from(TABLES[kind].keys).delete().match(signInKeys(kind, nodeId));
  if (error) throw error;
}

/**
 * Adds a replacement key by its SHA-256 hash and returns the node's status
 * after it. Null when there is no such node, or it was never linked. A
 * replacement that was made before and never used ends here.
 */
export async function replaceNodeKey(
  client: DBClient,
  kind: KeyedNode,
  nodeId: string,
  keyHash: string,
): Promise<"linked" | "pending" | null> {
  const { nodes, keys } = TABLES[kind];
  const { data: node, error } = await client.from(nodes).select("status").eq("id", nodeId).maybeSingle();
  if (error) throw error;
  if (!node) return null;

  const { data: current, error: keysError } = await client
    .from(keys)
    .select("created_at")
    .match(signInKeys(kind, nodeId))
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (keysError) throw keysError;
  // Pending without a key: it still has to run its install command.
  if (node.status === "pending" && !current) return null;

  if (node.status !== "linked") {
    await deleteKeys(client, kind, nodeId);
  } else if (current) {
    const { error: unusedError } = await client
      .from(keys)
      .delete()
      .match(signInKeys(kind, nodeId))
      .gt("created_at", current.created_at);
    if (unusedError) throw unusedError;
  }

  const { error: insertError } =
    kind === "obs"
      ? await client.from("obs_node_api_keys").insert({ node_id: nodeId, type: "rest_api", key_hash: keyHash })
      : await client.from("ingest_node_api_keys").insert({ node_id: nodeId, key_hash: keyHash });
  if (insertError) throw insertError;
  if (node.status === "linked") return "linked";

  const { error: statusError } = await client.from(nodes).update({ status: "pending" }).eq("id", nodeId);
  if (statusError) throw statusError;
  return "pending";
}

/**
 * The node that signs in with this key for the first time after a revoke, now
 * linked again. Null for a key we don't know, or of a node in another state.
 */
export async function linkNodeByReplacementKey(client: DBClient, kind: KeyedNode, keyHash: string): Promise<string | null> {
  const { nodes, keys } = TABLES[kind];
  const { data: key, error } = await client.from(keys).select("node_id").match(signInKeys(kind)).eq("key_hash", keyHash).maybeSingle();
  if (error) throw error;
  if (!key) return null;
  const { data: node, error: linkError } = await client
    .from(nodes)
    .update({ status: "linked" })
    .eq("id", key.node_id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (linkError) throw linkError;
  return node?.id ?? null;
}

/** Ends the keys from before the one a node uses. The key in use is fine, so a failure is reported, not thrown: the next lookup tries again. */
export async function endOlderNodeKeys(client: DBClient, kind: KeyedNode, nodeId: string, usedCreatedAt: string): Promise<void> {
  const { error } = await client
    .from(TABLES[kind].keys)
    .delete()
    .match(signInKeys(kind, nodeId))
    .lt("created_at", usedCreatedAt);
  if (error) reportError(error, "node-keys.end-older", { nodeId });
}
