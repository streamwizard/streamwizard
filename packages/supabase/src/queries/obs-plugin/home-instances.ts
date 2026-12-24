import type { SupabaseClient } from "@supabase/supabase-js";
import { codeOnlyError } from "../../lib/code-only-error";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// A home instance: OBS on a streamer's own computer, with its own plugin
// token. Service role only, like ./plugin-sessions.

type DBClient = SupabaseClient<Database>;
type PluginInstanceRow = Database["public"]["Tables"]["obs_plugin_instances"]["Row"];

const insertHomeInstance = withMetrics(
  "obs_plugin_instances",
  "insert",
  async (client: DBClient, userId: string, name: string, tokenHash: string) =>
    client
      .from("obs_plugin_instances")
      .insert({ user_id: userId, kind: "home", name, token_hash: tokenHash })
      .select("id")
      .single(),
);

/** Adds an OBS that may sign in with the token of this SHA-256, and returns its id. Throws on error, with its code only. */
export async function createHomePluginInstance(
  client: DBClient,
  { userId, name, tokenHash }: { userId: string; name: string; tokenHash: string },
): Promise<string> {
  const { data, error } = await insertHomeInstance(client, userId, name, tokenHash);
  if (error) throw codeOnlyError(error);
  return data.id;
}

/** A plugin instance as its owner may see it. Never the token hash. */
export type PluginInstanceSummary = Pick<
  PluginInstanceRow,
  "id" | "kind" | "name" | "created_at" | "last_used_at" | "revoked_at"
>;

const selectInstancesOfUser = withMetrics("obs_plugin_instances", "select", async (client: DBClient, userId: string) =>
  client
    .from("obs_plugin_instances")
    .select("id, kind, name, created_at, last_used_at, revoked_at")
    .eq("user_id", userId)
    .order("created_at"),
);

/** Every OBS of the user, home and cloud, revoked ones included, oldest first. Throws on error. */
export async function listPluginInstancesOfUser(client: DBClient, userId: string): Promise<PluginInstanceSummary[]> {
  const { data, error } = await selectInstancesOfUser(client, userId);
  if (error) throw error;
  return data;
}

const callRevoke = withMetrics("obs_plugin_instances", "update", async (client: DBClient, instanceId: string) =>
  client.rpc("revoke_obs_plugin_instance", { p_instance_id: instanceId }),
);

/**
 * Revokes an instance's token for good, and its open sessions
 * (`revoke_obs_plugin_instance`). Whoever's it is: check the owner first. False
 * when there is no such instance; true also when it was revoked before. Throws
 * on error.
 */
export async function revokePluginInstance(client: DBClient, instanceId: string): Promise<boolean> {
  const { data, error } = await callRevoke(client, instanceId);
  if (error) throw error;
  return data === true;
}
