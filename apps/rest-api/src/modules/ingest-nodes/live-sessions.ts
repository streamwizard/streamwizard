import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getOutputKeysForKey } from "@repo/supabase/queries/ingest/ingest";
import { getLiveSessionByWireId, type LiveSessionLookup } from "@repo/supabase/queries/ingest/live-sessions";
import { NodeLookupLimits } from "@/modules/ingest-nodes/lookup-limits";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import { sessionLatencyMs } from "@/modules/live-sessions/latency";

// An ingest node looks up a StreamWizard Live session by the wire id in the
// phone's first packet and gets the session secret, the owner and the OBS
// output keys back. A session the node may not serve (unknown, expired,
// ended, revoked, key turned off, owner without a Cloud OBS plan, bound to
// another node) is a miss:
// all misses get the same answer (404, or 429 over the miss limit), so a node
// can't tell one from another.

/**
 * The phone sessions' own lookup limits per node (lookup-limits.ts): 60
 * misses per 10 minutes, 30 requests a second with bursts of 100. A session
 * the node may serve is always served, whatever the miss count.
 */
const limits = new NodeLookupLimits({
  reportMessage: "ingest node over its live session miss limit",
  reportTag: "live-sessions.miss-limit",
});

/** Tests only. */
export function resetLiveSessionLookupLimits(): void {
  limits.clear();
}

export interface LiveSessionForNode {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  user_id: string;
  stream_key_id: string;
  output_keys: string[];
  /**
   * When the session was created. A restarted node refuses sessions created
   * before it started: an earlier process may have used their keys.
   */
  created_at: string;
  expires_at: string;
  /**
   * The session's latency budget in ms: the value stored with the session,
   * which the phone got when it created it (latency.ts). The node uses it
   * for this session.
   */
  latency_ms: number;
  /**
   * The auto-grow delay ceiling in ms (SWIRL-393, §4.5): the node may grow
   * this session's delay up to it. Left out when the session has none
   * (auto-grow off); else latency_ms <= latency_max_ms <= 10000.
   */
  latency_max_ms?: number;
  /**
   * The stream key's outage thresholds for the node's feed state machine, in
   * ms (SWIRL-286). Each is left out when the key has none: the node then
   * takes its default.
   */
  outage_degraded_ms?: number;
  outage_down_ms?: number;
  outage_back_ms?: number;
}

export type LookupLiveSessionResult =
  | { ok: true; session: LiveSessionForNode }
  | { ok: false; reason: "not_found" | "failed" }
  | { ok: false; reason: "too_many_misses" | "too_many_requests"; retryAfterSeconds: number };

/**
 * The row when the node may serve it now, else null. Also the check of a
 * live session's authorize (sessions.ts).
 */
export async function findServableSession(
  nodeId: string,
  wireId: string,
  now: () => number = Date.now,
): Promise<LiveSessionLookup | null> {
  const row = await getLiveSessionByWireId(supabase, wireId);
  if (!row || row.ended_at || row.revoked_at || !row.key_is_active || Date.parse(row.expires_at) <= now()) {
    return null;
  }
  // Bound to another node (SWIRL-418): a miss here. Unbound (env fallback) is served anywhere.
  if (row.node_id && row.node_id !== nodeId) return null;
  // The plan is checked again here: losing it turns the keys off, but that
  // sweep runs later than the plan ends.
  if (!(await accountHasLiveAccess(row.user_id))) return null;
  return row;
}

/**
 * GET /api/ingest-nodes/live-sessions/:session_id. `wireId` is null when the
 * path held no valid wire id; that counts as a miss like an unknown one.
 */
export async function lookupLiveSession(
  nodeId: string,
  wireId: string | null,
  now: () => number = Date.now,
): Promise<LookupLiveSessionResult> {
  const busyWait = limits.takeRequest(nodeId);
  if (busyWait !== null) return { ok: false, reason: "too_many_requests", retryAfterSeconds: busyWait };

  const row = wireId ? await findServableSession(nodeId, wireId, now) : null;
  // Counted right after the read, with no await in between.
  if (!row) return limits.countMiss(nodeId);

  const outputs = await getOutputKeysForKey(supabase, row.key_id);
  if (outputs.error) return { ok: false, reason: "failed" };

  let secret: string;
  try {
    secret = decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag);
  } catch {
    // Wrong TOKEN_ENCRYPTION_KEY or a damaged row. The cause stays out of
    // the report: it carries no detail worth the risk.
    reportError(new Error("live session secret could not be decrypted"), "live-sessions.decrypt", {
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
      stream_key_id: row.key_id,
      output_keys: (outputs.data ?? []).map((o) => o.output_key),
      created_at: new Date(row.created_at).toISOString(),
      expires_at: new Date(row.expires_at).toISOString(),
      latency_ms: sessionLatencyMs(row.latency_ms),
      ...(row.latency_max_ms != null ? { latency_max_ms: row.latency_max_ms } : {}),
      ...(row.outage_degraded_ms != null ? { outage_degraded_ms: row.outage_degraded_ms } : {}),
      ...(row.outage_down_ms != null ? { outage_down_ms: row.outage_down_ms } : {}),
      ...(row.outage_back_ms != null ? { outage_back_ms: row.outage_back_ms } : {}),
    },
  };
}
