import type { SupabaseClient } from "@supabase/supabase-js";
import { codeOnlyError } from "../../lib/code-only-error";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// Plugin tokens of cloud OBS instances, written for obs-instance-manager.
// Service-role client only. Every function acts only on OBS instances of the
// given node.

type DBClient = SupabaseClient<Database>;

const callIssue = withMetrics(
  "obs_plugin_instances",
  "upsert",
  async (client: DBClient, obsInstanceId: string, nodeId: string, tokenHash: string) =>
    client.rpc("issue_cloud_plugin_token", { p_obs_instance_id: obsInstanceId, p_node_id: nodeId, p_token_hash: tokenHash }),
);

const callRevoke = withMetrics("obs_plugin_instances", "update", async (client: DBClient, obsInstanceId: string, nodeId: string) =>
  client.rpc("revoke_cloud_plugin_token", { p_obs_instance_id: obsInstanceId, p_node_id: nodeId }),
);

/**
 * Stores `tokenHash` as the OBS instance's plugin token; the old token and
 * its open sessions are over. False when the OBS instance is not on this node.
 * Throws on error.
 */
export async function issueCloudPluginToken(
  client: DBClient,
  obsInstanceId: string,
  nodeId: string,
  tokenHash: string,
): Promise<boolean> {
  const { data, error } = await callIssue(client, obsInstanceId, nodeId, tokenHash);
  if (error) throw codeOnlyError(error);
  return data === true;
}

/**
 * Revokes the OBS instance's plugin token, if it has one. True when the OBS
 * instance is on this node (token or not), false otherwise. Throws on error.
 */
export async function revokeCloudPluginToken(client: DBClient, obsInstanceId: string, nodeId: string): Promise<boolean> {
  const { data, error } = await callRevoke(client, obsInstanceId, nodeId);
  if (error) throw error;
  return data === true;
}

const selectTokenHoldersOfNode = withMetrics("obs_plugin_instances", "select", async (client: DBClient, nodeId: string) =>
  client.from("obs_plugin_instances").select("id, obs_instances!inner(node_id)").eq("obs_instances.node_id", nodeId).is("revoked_at", null),
);

const updateRevoked = withMetrics("obs_plugin_instances", "update", async (client: DBClient, ids: string[]) =>
  client.from("obs_plugin_instances").update({ revoked_at: new Date().toISOString() }).in("id", ids).is("revoked_at", null),
);

/**
 * Revokes the plugin token of every OBS instance on a node. Their open sessions
 * end with it (a trigger on the table). An instance gets a new token at its next
 * start. Throws on error.
 */
export async function revokeCloudPluginTokensOfNode(client: DBClient, nodeId: string): Promise<void> {
  const { data, error } = await selectTokenHoldersOfNode(client, nodeId);
  if (error) throw error;
  if (data.length === 0) return;
  const { error: updateError } = await updateRevoked(
    client,
    data.map((row) => row.id),
  );
  if (updateError) throw updateError;
}
