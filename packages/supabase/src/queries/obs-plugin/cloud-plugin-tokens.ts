import type { SupabaseClient } from "@supabase/supabase-js";
import { codeOnlyError } from "../../lib/code-only-error";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// Plugin tokens of cloud OBS instances, written for obs-instance-manager.
// Service-role client only. Both functions act only on an OBS instance of the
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
