import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getOutputKeysForKey } from "@repo/supabase/queries/ingest/ingest";
import { getLiveSessionByWireId, type LiveSessionLookup } from "@repo/supabase/queries/ingest/live-sessions";
import { NODE_REQUEST_RATE, NodeLookupLimits, type NodeLookupResult, type NoSession } from "@/modules/ingest-nodes/lookup-limits";
import { accountMayKeepSessions } from "@/modules/live-sessions/access";
import { sessionLatencyMs } from "@/modules/live-sessions/latency";

// An ingest node looks up a phone's StreamWizard Live session by the wire id in
// the phone's first packet, and again every minute while the stream runs. It
// gets the session secret, the owner and the OBS output keys back.

const limits = new NodeLookupLimits({ action: "ingest-nodes.live-session", what: "live session", rate: NODE_REQUEST_RATE });

/** Tests only. */
export function resetLiveSessionLookupLimits(): void {
  limits.clear();
}

export interface LiveSessionForNode {
  session_id: string;
  /** Both ends derive their keys from it. Never logged. */
  session_secret: string;
  protocol_version: number;
  user_id: string;
  stream_key_id: string;
  /** Secrets, like the one above. */
  output_keys: string[];
  /**
   * A node that restarted refuses sessions created before it started: its
   * earlier process may have used their keys.
   */
  created_at: string;
  expires_at: string;
  /** The delay stored with the session, the one the phone was told. */
  latency_ms: number;
  /** How far the node may let the delay grow. Left out when it doesn't grow. */
  latency_max_ms?: number;
  /** The stream key's outage thresholds. The node has a default for each one left out. */
  outage_degraded_ms?: number;
  outage_down_ms?: number;
  outage_back_ms?: number;
}

/**
 * The session if this node may serve it now: open, on a key that is on, of an
 * account that may keep it, and bound to this node or to none. Also the check
 * before a phone's stream is recorded (sessions.ts). Throws when the session or
 * the account can't be read.
 */
export async function findServableSession(nodeId: string, wireId: string): Promise<LiveSessionLookup | NoSession> {
  const row = await getLiveSessionByWireId(supabase, wireId);
  if (!row || (row.node_id !== null && row.node_id !== nodeId)) return "unknown";
  if (row.ended_at || row.revoked_at || !row.key_is_active || Date.parse(row.expires_at) <= Date.now()) return "revoked";
  // A plan that ends or a ban turns the keys off, but later than this sees it.
  return (await accountMayKeepSessions(row.user_id)) ? row : "revoked";
}

/** GET /api/ingest-nodes/live-sessions/:session_id */
export function lookupLiveSession(nodeId: string, wireId: string | null): Promise<NodeLookupResult<LiveSessionForNode>> {
  return limits.lookup(nodeId, wireId, async (id) => {
    const row = await findServableSession(nodeId, id);
    if (row === "revoked" || row === "unknown") return row;
    const outputs = await getOutputKeysForKey(supabase, row.key_id);
    if (!outputs.data) throw outputs.error;
    return {
      session_id: row.wire_id,
      session_secret: decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag),
      protocol_version: row.protocol_version,
      user_id: row.user_id,
      stream_key_id: row.key_id,
      output_keys: outputs.data.map((o) => o.output_key),
      created_at: new Date(row.created_at).toISOString(),
      expires_at: new Date(row.expires_at).toISOString(),
      latency_ms: sessionLatencyMs(row.latency_ms),
      latency_max_ms: row.latency_max_ms ?? undefined,
      outage_degraded_ms: row.outage_degraded_ms ?? undefined,
      outage_down_ms: row.outage_down_ms ?? undefined,
      outage_back_ms: row.outage_back_ms ?? undefined,
    };
  });
}
