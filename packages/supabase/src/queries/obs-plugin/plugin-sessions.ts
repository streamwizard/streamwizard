import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

// The OBS plugin's instances (one per OBS, holder of a plugin token) and the
// sessions a token opens (bonded protocol, plugin side). Service role only:
// the tables hold token hashes and encrypted session secrets, so callers
// pass the service-role client.

type DBClient = SupabaseClient<Database>;

type PluginInstanceRow = Database["public"]["Tables"]["obs_plugin_instances"]["Row"];
type PluginSessionRow = Database["public"]["Tables"]["plugin_sessions"]["Row"];

/** A plugin instance as the token check reads it. Never the token hash. */
export type PluginInstanceAuth = Pick<PluginInstanceRow, "id" | "user_id" | "kind" | "name" | "revoked_at">;

const selectPluginInstanceByTokenHash = withMetrics(
  "obs_plugin_instances",
  "select",
  async (client: DBClient, tokenHash: string) =>
    client
      .from("obs_plugin_instances")
      .select("id, user_id, kind, name, revoked_at")
      .eq("token_hash", tokenHash)
      .maybeSingle(),
);

/**
 * The instance that holds the plugin token with this SHA-256 hex hash,
 * revoked ones included (the caller decides), or null. Throws on error: a
 * failed read must never look like an unknown token, because the plugin
 * deletes a token the API calls unknown.
 */
export async function getPluginInstanceByTokenHash(client: DBClient, tokenHash: string): Promise<PluginInstanceAuth | null> {
  const { data, error } = await selectPluginInstanceByTokenHash(client, tokenHash);
  if (error) throw error;
  return data;
}

const PLUGIN_TOKEN_PAGE = 1000;

const selectActivePluginTokenHashes = withMetrics(
  "obs_plugin_instances",
  "select",
  async (client: DBClient, afterId: string | null, signal: AbortSignal | undefined) => {
    let query = client.from("obs_plugin_instances").select("id, token_hash").is("revoked_at", null);
    if (afterId !== null) query = query.gt("id", afterId);
    query = query.order("id").limit(PLUGIN_TOKEN_PAGE);
    return signal ? query.abortSignal(signal) : query;
  },
);

/**
 * Every instance that is not revoked, as its id and token hash only, in pages
 * of 1000 by id (keyset, so a revoke during the read can't shift a row past
 * a page). For the rest-api's reload of known tokens. Throws on error and on
 * `signal` abort.
 */
export async function listActivePluginTokenHashes(
  client: DBClient,
  signal?: AbortSignal,
): Promise<Pick<PluginInstanceRow, "id" | "token_hash">[]> {
  const rows: Pick<PluginInstanceRow, "id" | "token_hash">[] = [];
  let afterId: string | null = null;
  for (;;) {
    const { data, error } = await selectActivePluginTokenHashes(client, afterId, signal);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PLUGIN_TOKEN_PAGE) return rows;
    afterId = data[data.length - 1]!.id;
  }
}

export interface PluginSessionInsert {
  instance_id: string;
  /** The hash the caller matched; the insert is refused when the instance has another token by now. */
  token_hash: string;
  wire_id: string;
  secret_ciphertext: string;
  secret_iv: string;
  secret_tag: string;
  protocol_version: number;
  created_ip: string | null;
  /** Seconds until the session expires, 60..86400 (the function refuses others). */
  lifetime_s: number;
  /** The ingest node the session is bound to; null on the env endpoints fallback. */
  node_id: string | null;
  /** The plugin build "x.y.z" from its User-Agent; null when not stated. */
  client_build: string | null;
}

const callCreatePluginSession = withMetrics("plugin_sessions", "insert", async (client: DBClient, row: PluginSessionInsert) =>
  client.rpc("create_plugin_session", {
    p_instance_id: row.instance_id,
    p_token_hash: row.token_hash,
    p_wire_id: row.wire_id,
    p_secret_ciphertext: row.secret_ciphertext,
    p_secret_iv: row.secret_iv,
    p_secret_tag: row.secret_tag,
    p_protocol_version: row.protocol_version,
    p_created_ip: row.created_ip,
    p_lifetime_s: row.lifetime_s,
    p_node_id: row.node_id ?? undefined,
    p_client_build: row.client_build ?? undefined,
  }),
);

/**
 * Opens a session for a plugin instance and revokes the instance's open
 * ones, in one transaction (`create_plugin_session`). `data` is null when
 * the instance was revoked, deleted or given another token after the caller
 * checked it. `error` is the PostgREST error by code only; 23505 means the
 * wire id was taken.
 */
export async function createPluginSession(
  client: DBClient,
  row: PluginSessionInsert,
): Promise<{ data: { wire_id: string; expires_at: string } | null; error: { code: string } | null }> {
  const { data, error } = await callCreatePluginSession(client, row);
  if (error) return { data: null, error: { code: error.code } };
  return { data: data?.[0] ?? null, error: null };
}

const callRenewPluginSession = withMetrics(
  "plugin_sessions",
  "update",
  async (client: DBClient, wireId: string, instanceId: string, lifetimeS: number) =>
    client.rpc("renew_plugin_session", { p_wire_id: wireId, p_instance_id: instanceId, p_lifetime_s: lifetimeS }),
);

/**
 * Renews one of the instance's sessions in place (`renew_plugin_session`):
 * expires_at becomes now plus `lifetimeS` (60..86400). `data` is null when
 * the instance has no session with this wire id, or it has ended, was
 * revoked or has expired, or the instance is revoked; the same answer for
 * all of them. The plan check is the caller's. `error` is by code only.
 */
export async function renewPluginSessionForInstance(
  client: DBClient,
  wireId: string,
  instanceId: string,
  lifetimeS: number,
): Promise<{ data: { wire_id: string; expires_at: string } | null; error: { code: string } | null }> {
  const { data, error } = await callRenewPluginSession(client, wireId, instanceId, lifetimeS);
  if (error) return { data: null, error: { code: error.code } };
  return { data: data?.[0] ?? null, error: null };
}

const closePluginSessionForInstance = withMetrics(
  "plugin_sessions",
  "update",
  async (client: DBClient, wireId: string, instanceId: string) =>
    client
      .from("plugin_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("wire_id", wireId)
      .eq("instance_id", instanceId)
      .is("ended_at", null)
      .select("id"),
);

const selectPluginSessionForInstance = withMetrics(
  "plugin_sessions",
  "select",
  async (client: DBClient, wireId: string, instanceId: string) =>
    client.from("plugin_sessions").select("id").eq("wire_id", wireId).eq("instance_id", instanceId).maybeSingle(),
);

/**
 * Ends one of the instance's sessions. The first call sets ended_at; later
 * calls change nothing (endedNow: false). null when the instance has no
 * session with this wire id, the same answer as for another instance's.
 * Throws on error.
 */
export async function endPluginSessionForInstance(
  client: DBClient,
  wireId: string,
  instanceId: string,
): Promise<{ endedNow: boolean } | null> {
  const closed = await closePluginSessionForInstance(client, wireId, instanceId);
  if (closed.error) throw closed.error;
  if (closed.data?.[0]) return { endedNow: true };

  const existing = await selectPluginSessionForInstance(client, wireId, instanceId);
  if (existing.error) throw existing.error;
  return existing.data ? { endedNow: false } : null;
}

/** A plugin session as the ingest node lookup reads it, with its instance's state. */
export type PluginSessionLookup = Pick<
  PluginSessionRow,
  | "wire_id"
  | "instance_id"
  | "user_id"
  | "secret_ciphertext"
  | "secret_iv"
  | "secret_tag"
  | "protocol_version"
  | "created_at"
  | "expires_at"
  | "ended_at"
  | "revoked_at"
  | "node_id"
  | "client_build"
> & { instance_revoked: boolean };

const selectPluginSessionByWireId = withMetrics("plugin_sessions", "select", async (client: DBClient, wireId: string) =>
  client
    .from("plugin_sessions")
    .select(
      "wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_at, expires_at, ended_at, revoked_at, node_id, client_build, obs_plugin_instances!inner(revoked_at)",
    )
    .eq("wire_id", wireId)
    .maybeSingle(),
);

/**
 * The plugin session with this wire id, ended, revoked and expired ones
 * included (the caller decides), or null. `instance_revoked` is true when
 * its instance is revoked or can't be read. Throws on error.
 */
export async function getPluginSessionByWireId(client: DBClient, wireId: string): Promise<PluginSessionLookup | null> {
  const { data, error } = await selectPluginSessionByWireId(client, wireId);
  if (error) throw error;
  if (!data) return null;
  const { obs_plugin_instances: instance, ...session } = data;
  const instanceRow = Array.isArray(instance) ? instance[0] : instance;
  return { ...session, instance_revoked: !instanceRow || instanceRow.revoked_at !== null };
}

const selectOpenPluginSessionNodeIds = withMetrics("plugin_sessions", "select", async (client: DBClient, userId: string) =>
  client
    .from("plugin_sessions")
    .select("node_id")
    .eq("user_id", userId)
    .is("ended_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .not("node_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(10),
);

/**
 * The nodes of the user's open plugin sessions (not ended, revoked or
 * expired), newest session first. A phone session follows them
 * (SWIRL-418). Throws on error.
 */
export async function listOpenPluginSessionNodeIds(client: DBClient, userId: string): Promise<string[]> {
  const { data, error } = await selectOpenPluginSessionNodeIds(client, userId);
  if (error) throw error;
  return data.flatMap((r) => (r.node_id ? [r.node_id] : []));
}
