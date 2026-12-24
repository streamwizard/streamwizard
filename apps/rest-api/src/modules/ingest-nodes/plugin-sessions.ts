import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getActiveOutputKeysForUser } from "@repo/supabase/queries/ingest/account-keys";
import { getPluginSessionByWireId, type PluginSessionLookup } from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { NodeLookupLimits, type NodeLookupResult, type NoSession } from "@/modules/ingest-nodes/lookup-limits";
import { accountMayKeepSessions } from "@/modules/live-sessions/access";
import { pluginSessionLatencyMs } from "@/modules/obs-plugin/latency";

// The OBS plugin's side of live-sessions.ts: an ingest node looks up a plugin
// session by the wire id in the plugin's first packet, and again while the
// plugin is connected. It gets the session secret, the owner, the plugin
// instance and the account's OBS output keys back.

const limits = new NodeLookupLimits({
  action: "ingest-nodes.plugin-session",
  what: "plugin session",
  // A full node has 1024 plugins and checks each of them every 30 s: 34 a second.
  rate: { ratePerSecond: 60, burst: 200 },
});

/** Tests only. */
export function resetPluginSessionLookupLimits(): void {
  limits.clear();
}

export interface PluginSessionForNode {
  session_id: string;
  /** Both ends derive their keys from it. Never logged. */
  session_secret: string;
  protocol_version: number;
  user_id: string;
  /** The plugin instance (obs_plugin_instances.id) the session belongs to. */
  instance_id: string;
  /**
   * Every active output key of the account, oldest first: the feeds this
   * connection may get. Read at each lookup, so the node notices a key that was
   * added, turned off or rotated.
   */
  output_keys: string[];
  /** The same keys in the same order, with the feed id the plugin picks one by. */
  feeds: { id: string; output_key: string }[];
  /** As for a phone's session (live-sessions.ts). */
  created_at: string;
  expires_at: string;
  /** The delay the plugin was told when it opened the session. */
  latency_ms: number;
  /** The plugin build "x.y.z" that opened the session, or null. */
  client_build: string | null;
}

/** The session if this node may serve it now. Throws when the session or the account can't be read. */
async function findServableSession(nodeId: string, wireId: string): Promise<PluginSessionLookup | NoSession> {
  const row = await getPluginSessionByWireId(supabase, wireId);
  if (!row || (row.node_id !== null && row.node_id !== nodeId)) return "unknown";
  if (row.ended_at || row.revoked_at || row.instance_revoked || Date.parse(row.expires_at) <= Date.now()) return "revoked";
  // Nothing else ends a plugin session when a plan ends or an account is banned.
  return (await accountMayKeepSessions(row.user_id)) ? row : "revoked";
}

/** GET /api/ingest-nodes/plugin-sessions/:session_id */
export function lookupPluginSession(
  nodeId: string,
  wireId: string | null,
): Promise<NodeLookupResult<PluginSessionForNode>> {
  return limits.lookup(nodeId, wireId, async (id) => {
    const row = await findServableSession(nodeId, id);
    if (row === "revoked" || row === "unknown") return row;
    const outputs = await getActiveOutputKeysForUser(supabase, row.user_id);
    return {
      session_id: row.wire_id,
      session_secret: decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag),
      protocol_version: row.protocol_version,
      user_id: row.user_id,
      instance_id: row.instance_id,
      output_keys: outputs.map((o) => o.output_key),
      feeds: outputs.map((o) => ({ id: o.id, output_key: o.output_key })),
      created_at: new Date(row.created_at).toISOString(),
      expires_at: new Date(row.expires_at).toISOString(),
      latency_ms: pluginSessionLatencyMs(),
      client_build: row.client_build,
    };
  });
}
