import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import {
  endIngestSession,
  getOutputKeysForKey,
  getStreamKeyOwner,
  insertIngestSession,
  touchStreamKey,
} from "@repo/supabase/queries/ingest/ingest";
import { endOpenIngestSessionsForNode, getValidIngestSession } from "@repo/supabase/queries/ingest/node-sessions";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { endIngestSessionOnWsServer, postInternalBroadcast, registerIngestSessionOnWs } from "@/lib/ws-server";
import type { OpenIngestSessionInput } from "@/modules/ingest-nodes/schemas";

// An ingest node opens a session when a streamer connects and ends it when
// they leave. The node never names the user: it comes from the stream key on
// open and from the session row on end. A node can only end sessions it
// opened; another node's session gets the same 404 as a missing one. While the
// streamer is live the node checks the session again every minute.

/** The product the key's owner needs a plan for, to go live and to stay live. */
const CLOUD_OBS_PRODUCT = "cloud_obs";

/**
 * Stream keys that find nothing, per node: 30 per 10-minute window from the
 * first miss, per rest-api replica. The key is looked up first and a miss is
 * counted right after (no await in between, so parallel requests can't slip
 * past). Over the limit a miss gets 429 instead of 403. A key that is found is
 * always served.
 */
const keyMisses = new MissLimiter({ limit: 30, windowMs: 10 * 60 * 1000, maxEntries: 10_000 });

/** Tests only. */
export function resetKeyFailures(): void {
  keyMisses.clear();
}

/** Encoders retry a failed open and nodes check every live session each minute,
 *  so the same failure for the same key is reported once an hour. */
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

function reportSessionError(
  error: unknown,
  context: string,
  ids: { nodeId: string; sessionId?: string; userId?: string; keyId?: string },
): void {
  if (allowReport(`${context} ${ids.keyId} ${errorFingerprint(error)}`)) reportError(error, context, ids);
}

export interface OpenedSession {
  session_id: string;
  user_id: string;
  stream_key_id: string;
  label: string | null;
  output_keys: string[];
}

/**
 * POST /api/ingest-nodes/sessions: authorizes a stream key and opens a
 * session on the calling node. "invalid_key" for an unknown or inactive key
 * (the node rejects the streamer).
 *
 * Latency matters: the media plane gives up after 5s.
 */
export async function openSession(
  nodeId: string,
  input: OpenIngestSessionInput,
): Promise<{ ok: true; session: OpenedSession } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  const context = "ingest-nodes.open-session";
  const { protocol, stream_key, remote_ip } = input;

  let owner: Awaited<ReturnType<typeof getStreamKeyOwner>>;
  try {
    owner = await getStreamKeyOwner(supabase, stream_key, CLOUD_OBS_PRODUCT);
  } catch (err) {
    // A database error is not a miss.
    reportSessionError(err, context, { nodeId });
    return { ok: false, reason: "failed" };
  }
  if (!owner) {
    if (keyMisses.isBlocked(nodeId)) return { ok: false, reason: "rate_limited" };
    keyMisses.recordMiss(nodeId);
    return { ok: false, reason: "invalid_key" };
  }

  void touchStreamKey(supabase, owner.key_id).catch(() => {});

  const [inserted, outputs] = await Promise.all([
    insertIngestSession(supabase, {
      user_id: owner.user_id,
      key_id: owner.key_id,
      stream_key_prefix: owner.key_prefix,
      protocol,
      remote_ip: remote_ip ?? null,
      node_id: nodeId,
    }),
    getOutputKeysForKey(supabase, owner.key_id),
  ]);
  const ids = { nodeId, userId: owner.user_id, keyId: owner.key_id };
  if (inserted.error || !inserted.data) {
    reportSessionError(inserted.error, context, ids);
    return { ok: false, reason: "failed" };
  }
  const sessionId = inserted.data.id;
  if (outputs.error) {
    reportSessionError(outputs.error, context, { ...ids, sessionId });
    // Don't leave an open session behind for a stream the node will reject.
    await endIngestSession(supabase, sessionId, nodeId, null).catch((err) =>
      reportSessionError(err, context, { ...ids, sessionId }),
    );
    return { ok: false, reason: "failed" };
  }

  // Short timeout and never throws: ws-server looks a session up in the DB
  // when it hasn't heard of it.
  await registerIngestSessionOnWs({
    session_id: sessionId,
    user_id: owner.user_id,
    node_id: nodeId,
    stream_key_id: owner.key_id,
    label: owner.label,
  });

  return {
    ok: true,
    session: {
      session_id: sessionId,
      user_id: owner.user_id,
      stream_key_id: owner.key_id,
      label: owner.label,
      output_keys: (outputs.data ?? []).map((o) => o.output_key),
    },
  };
}

/**
 * GET /api/ingest-nodes/sessions/:id: may this running session go on? Its
 * current output keys if so. "revoked" when it could not be opened again: it
 * ended, its key was deleted, turned off or rotated, or the plan is gone. The
 * node then ends the stream. It keeps the stream on "failed", so an error is
 * never answered as "revoked".
 */
export async function checkSession(
  nodeId: string,
  sessionId: string,
): Promise<{ ok: true; output_keys: string[] } | { ok: false; reason: "revoked" | "failed" }> {
  const context = "ingest-nodes.check-session";
  let session: Awaited<ReturnType<typeof getValidIngestSession>>;
  try {
    session = await getValidIngestSession(supabase, sessionId, nodeId, CLOUD_OBS_PRODUCT);
  } catch (err) {
    reportSessionError(err, context, { nodeId });
    return { ok: false, reason: "failed" };
  }
  if (!session) return { ok: false, reason: "revoked" };

  const outputs = await getOutputKeysForKey(supabase, session.key_id);
  if (outputs.error || !outputs.data) {
    reportSessionError(outputs.error, context, {
      nodeId,
      sessionId,
      userId: session.user_id,
      keyId: session.key_id,
    });
    return { ok: false, reason: "failed" };
  }
  return { ok: true, output_keys: outputs.data.map((o) => o.output_key) };
}

/**
 * POST /api/ingest-nodes/sessions/:id/end
 * → true, also when it had already ended
 * → false when no session with this id was opened by this node
 *
 * The node's first report is announced, also when a rotated or turned off key
 * had ended the session in the database: this is when its stream stops.
 */
export async function endSession(nodeId: string, id: string, bitrate: number | null): Promise<boolean> {
  const ended = await endIngestSession(supabase, id, nodeId, bitrate === null ? null : Math.round(bitrate));
  if (!ended) return false;

  void endIngestSessionOnWsServer(id);
  if (ended.firstReport) broadcastSessionEnded(nodeId, id, ended.user_id);
  return true;
}

/** The node used to send this itself. The auto-switcher drops the session at
 *  once instead of waiting for its stats to time out. */
function broadcastSessionEnded(nodeId: string, sessionId: string, userId: string): void {
  void postInternalBroadcast(userId, "streamwizard.ingest_session_ended", { session_id: sessionId, node_id: nodeId });
}

/**
 * POST /api/ingest-nodes/me/sessions/end-open: ends every session the node
 * still has open, left by a run that stopped without ending them. The node
 * calls it once at start, before it takes any streamer. Returns how many.
 */
export async function endOpenSessions(nodeId: string): Promise<number> {
  const ended = await endOpenIngestSessionsForNode(supabase, nodeId);
  for (const session of ended) {
    void endIngestSessionOnWsServer(session.id);
    broadcastSessionEnded(nodeId, session.id, session.user_id);
  }
  return ended.length;
}
