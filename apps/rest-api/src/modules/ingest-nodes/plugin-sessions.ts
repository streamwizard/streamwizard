import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getActiveOutputKeysForUser } from "@repo/supabase/queries/ingest/ingest";
import { getPluginSessionByWireId, type PluginSessionLookup } from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { NodeLookupLimits } from "@/modules/ingest-nodes/lookup-limits";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import { pluginSessionLatencyMs } from "@/modules/obs-plugin/latency";

// An ingest node looks up an OBS plugin session by the wire id in the
// plugin's first packet (SWIRL-146, SWIRL-219) and gets the session secret,
// the owner, the plugin instance and the account's OBS output keys back: the
// plugin-side twin of live-sessions.ts. A session the node may not serve
// (unknown, expired, ended, revoked, instance revoked, owner without access,
// bound to another node)
// is a miss: all misses get the same answer (404, or 429 over the miss
// limit), so a node can't tell one from another.

/**
 * The plugin sessions' own lookup limits per node (lookup-limits.ts), apart
 * from the phone sessions': 60 misses per 10 minutes, 30 requests a second
 * with bursts of 100. A session the node may serve is always served.
 */
const limits = new NodeLookupLimits({
  reportMessage: "ingest node over its plugin session miss limit",
  reportTag: "plugin-sessions.miss-limit",
});

/** Tests only. */
export function resetPluginSessionLookupLimits(): void {
  limits.clear();
}

export interface PluginSessionForNode {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  user_id: string;
  /** The plugin instance (obs_plugin_instances.id) the session belongs to. */
  instance_id: string;
  /**
   * Every active OBS output key of the account, oldest first: the feeds
   * this plugin connection may receive. Read at each lookup, so the node's
   * re-check picks up a key that was added, turned off or rotated.
   */
  output_keys: string[];
  /**
   * The same keys in the same order with their row id, the feed id the
   * plugin picks from GET /api/obs-plugin/feeds.
   */
  feeds: { id: string; output_key: string }[];
  /**
   * When the session was created. A restarted node refuses sessions created
   * before it started: an earlier process may have used their keys.
   */
  created_at: string;
  expires_at: string;
  /**
   * The session's latency budget in ms: the value the plugin got when it
   * created the session, unless a restart changed LIVE_PLUGIN_LATENCY_MS
   * since. The node uses it for this connection.
   */
  latency_ms: number;
  /** The plugin build "x.y.z" the session was created with, or null. */
  client_build: string | null;
}

export type LookupPluginSessionResult =
  | { ok: true; session: PluginSessionForNode }
  | { ok: false; reason: "not_found" | "failed" }
  | { ok: false; reason: "too_many_misses" | "too_many_requests"; retryAfterSeconds: number };

/** The row when the node may serve it now, else null. */
async function findServableSession(nodeId: string, wireId: string, now: () => number): Promise<PluginSessionLookup | null> {
  const row = await getPluginSessionByWireId(supabase, wireId);
  if (!row || row.ended_at || row.revoked_at || row.instance_revoked || Date.parse(row.expires_at) <= now()) {
    return null;
  }
  // Bound to another node (SWIRL-418): a miss here. Unbound (env fallback) is served anywhere.
  if (row.node_id && row.node_id !== nodeId) return null;
  // The account's access is checked at every lookup: nothing revokes a
  // plugin session when a plan ends.
  if (!(await accountHasLiveAccess(row.user_id))) return null;
  return row;
}

/**
 * GET /api/ingest-nodes/plugin-sessions/:session_id. `wireId` is null when
 * the path held no valid wire id; that counts as a miss like an unknown one.
 */
export async function lookupPluginSession(
  nodeId: string,
  wireId: string | null,
  now: () => number = Date.now,
): Promise<LookupPluginSessionResult> {
  const busyWait = limits.takeRequest(nodeId);
  if (busyWait !== null) return { ok: false, reason: "too_many_requests", retryAfterSeconds: busyWait };

  const row = wireId ? await findServableSession(nodeId, wireId, now) : null;
  // Counted right after the read, with no await in between.
  if (!row) return limits.countMiss(nodeId);

  const outputs = await getActiveOutputKeysForUser(supabase, row.user_id);
  if (outputs.error) return { ok: false, reason: "failed" };

  let secret: string;
  try {
    secret = decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag);
  } catch {
    // Wrong TOKEN_ENCRYPTION_KEY or a damaged row. The cause stays out of
    // the report: it carries no detail worth the risk.
    reportError(new Error("plugin session secret could not be decrypted"), "plugin-sessions.decrypt", {
      node_id: nodeId,
      session_id: row.wire_id,
    });
    return { ok: false, reason: "failed" };
  }

  return {
    ok: true,
    session: {
      session_id: row.wire_id,
      session_secret: secret,
      protocol_version: row.protocol_version,
      user_id: row.user_id,
      instance_id: row.instance_id,
      output_keys: (outputs.data ?? []).map((o) => o.output_key),
      feeds: (outputs.data ?? []).map((o) => ({ id: o.id, output_key: o.output_key })),
      created_at: new Date(row.created_at).toISOString(),
      expires_at: new Date(row.expires_at).toISOString(),
      latency_ms: pluginSessionLatencyMs(),
      client_build: row.client_build,
    },
  };
}
