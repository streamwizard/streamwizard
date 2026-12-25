import type { IngestSessionEndReason } from "@repo/schemas/ws-server";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import {
  endIngestSession,
  getOutputKeysForKey,
  getStreamKeyOwner,
  type IngestSessionInsert,
  insertIngestSession,
  type StreamKeyOwner,
  touchStreamKey,
} from "@repo/supabase/queries/ingest/ingest";
import {
  endOpenIngestSessionsForLiveSession,
  endOpenIngestSessionsForNode,
  getValidIngestSession,
} from "@repo/supabase/queries/ingest/node-sessions";
import { CLOUD_OBS_PRODUCT } from "@repo/supabase/queries/subscriptions/subscriptions";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { TokenBucketLimiter } from "@/lib/token-bucket";
import { endIngestSessionOnWsServer, postInternalBroadcast, registerIngestSessionOnWs } from "@/lib/ws-server";
import { findServableSession } from "@/modules/ingest-nodes/live-sessions";
import { NODE_REQUEST_RATE } from "@/modules/ingest-nodes/lookup-limits";
import type { OpenIngestSessionInput } from "@/modules/ingest-nodes/schemas";
import { accountMayKeepSessions, accountMayOpenSession } from "@/modules/live-sessions/access";

// An ingest node opens a session when a streamer connects and ends it when
// they leave. The node never names the user: it comes from the stream key or the
// phone's live session on open and from the session row on end. A node can only end sessions it
// opened; another node's session gets the same 404 as a missing one. While the
// streamer is live the node checks the session again every minute.

/**
 * Stream keys that find nothing, per node: 30 per 10-minute window from the
 * first miss, per rest-api replica. The key is looked up first and a miss is
 * counted right after (no await in between, so parallel requests can't slip
 * past). Over the limit a miss gets 429 instead of 403. A key that is found is
 * always served.
 */
const keyMisses = new MissLimiter({ limit: 30, windowMs: 10 * 60 * 1000, maxEntries: 10_000 });

/** Checks of running sessions per node, counted before the database read. */
const checkRequests = new TokenBucketLimiter(NODE_REQUEST_RATE);

/** Tests only. */
export function resetKeyFailures(): void {
  keyMisses.clear();
  checkRequests.clear();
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

/** Counts a key that found nothing, or refuses it over the limit. Call it right after the lookup. */
function countMiss(nodeId: string): { ok: false; reason: "invalid_key" | "rate_limited" } {
  if (!keyMisses.isBlocked(nodeId)) {
    keyMisses.recordMiss(nodeId);
    return { ok: false, reason: "invalid_key" };
  }
  const action = "ingest-nodes.stream-key-misses";
  // The node only, never the key.
  if (allowReport(`${action} ${nodeId}`)) {
    reportError(new Error("ingest node over its stream key miss limit"), action, { nodeId });
  }
  return { ok: false, reason: "rate_limited" };
}

/**
 * A node gives up on a call after 5 s and sends it again, while we may still be
 * working on the first one. `requestedAt` tells the two apart: a call only ends
 * what is older than itself. `signal` is aborted when the node has given up.
 */
export interface NodeCall {
  requestedAt: Date;
  signal: AbortSignal;
}

export interface OpenedSession {
  session_id: string;
  user_id: string;
  stream_key_id: string;
  label: string | null;
  output_keys: string[];
  /** The stream key's SRT passphrase, null for none. A secret: never logged. */
  srt_passphrase: string | null;
}

/** Whose stream it is, and the live session it belongs to when a phone sends it. */
type SessionOwner = StreamKeyOwner & Pick<IngestSessionInsert, "live_session_id">;

/**
 * The owner of a phone's live session, if this node may serve it now: the
 * phone's stream key was checked when it opened the session. SRT passphrases
 * have no part in it.
 */
async function liveSessionOwner(nodeId: string, wireId: string): Promise<SessionOwner | null> {
  const row = await findServableSession(nodeId, wireId);
  if (row === "revoked" || row === "unknown") return null;
  return {
    user_id: row.user_id,
    key_id: row.key_id,
    label: row.key_label,
    key_prefix: row.key_prefix,
    srt_passphrase: null,
    live_session_id: row.id,
  };
}

/** The owner of a stream key, if that account may open a stream now: the same rule as for a phone's live session. */
async function streamKeyOwner(streamKey: string): Promise<StreamKeyOwner | null> {
  const owner = await getStreamKeyOwner(supabase, streamKey, CLOUD_OBS_PRODUCT);
  return owner && (await accountMayOpenSession(owner.user_id)) ? owner : null;
}

/**
 * Inserts the session row; "overtaken" when a later call already did. A live
 * session has one open row per node, so the row this node left open (it asked
 * again after a lost answer, or restarted) is ended first. When two of these
 * calls run at once the database refuses the second row (23505): the later call
 * then ends the earlier one's row and tries again, and the earlier call finds
 * nothing to end and stops there.
 */
async function insertSession(
  row: IngestSessionInsert,
  requestedAt: Date,
): Promise<{ data: { id: string } | null; error: unknown } | "overtaken"> {
  if (!row.live_session_id) return insertIngestSession(supabase, row);
  for (let retry = false; ; retry = true) {
    try {
      const ended = await endOpenIngestSessionsForLiveSession(supabase, row.live_session_id, row.node_id, requestedAt);
      for (const session of ended) announceEnded(row.node_id, session.id, session.user_id);
    } catch (error) {
      return { data: null, error };
    }
    const inserted = await insertIngestSession(supabase, row);
    if (inserted.error?.code !== "23505") return inserted;
    if (retry) return "overtaken";
  }
}

/**
 * POST /api/ingest-nodes/sessions: authorizes a stream key, or a phone's live
 * session by its wire id, and opens a session on the calling node.
 * "invalid_key" for a key or live session that is unknown or not in use any
 * more (the node rejects the streamer).
 *
 * Latency matters: the media plane gives up after 5s. "failed" also answers a
 * call that a later one overtook: the node asks again by itself.
 */
export async function openSession(
  nodeId: string,
  input: OpenIngestSessionInput,
  { requestedAt, signal }: NodeCall,
): Promise<{ ok: true; session: OpenedSession } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  const context = "ingest-nodes.open-session";
  const { protocol, remote_ip } = input;

  let owner: SessionOwner | null;
  try {
    owner =
      input.protocol === "swl"
        ? await liveSessionOwner(nodeId, input.live_session_id)
        : await streamKeyOwner(input.stream_key);
  } catch (err) {
    // A database error is not a miss.
    reportSessionError(err, context, { nodeId });
    return { ok: false, reason: "failed" };
  }
  if (!owner) return countMiss(nodeId);
  // Nobody would report or end the session.
  if (signal.aborted) return { ok: false, reason: "failed" };

  void touchStreamKey(supabase, owner.key_id).catch(() => {});

  const [inserted, outputs] = await Promise.all([
    insertSession(
      {
        user_id: owner.user_id,
        key_id: owner.key_id,
        stream_key_prefix: owner.key_prefix,
        protocol,
        remote_ip: remote_ip ?? null,
        started_at: requestedAt.toISOString(),
        node_id: nodeId,
        // Left out for a stream key, so an older database takes the row.
        ...(owner.live_session_id ? { live_session_id: owner.live_session_id } : {}),
      },
      requestedAt,
    ),
    getOutputKeysForKey(supabase, owner.key_id),
  ]);
  if (inserted === "overtaken") return { ok: false, reason: "failed" };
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
      srt_passphrase: owner.srt_passphrase,
    },
  };
}

/**
 * POST /api/ingest-nodes/srt-passphrase: the SRT passphrase of a stream key, or
 * null when it has none. The node needs it before the SRT handshake ends, so
 * before it can open a session. A key that the open refuses is refused here
 * too, in the same count. A passphrase that can't be read is "failed": the node
 * would take null for a key without one.
 */
export async function lookupSrtPassphrase(
  nodeId: string,
  streamKey: string,
): Promise<{ ok: true; srt_passphrase: string | null } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  try {
    const owner = await streamKeyOwner(streamKey);
    return owner ? { ok: true, srt_passphrase: owner.srt_passphrase } : countMiss(nodeId);
  } catch (err) {
    reportSessionError(err, "ingest-nodes.srt-passphrase", { nodeId });
    return { ok: false, reason: "failed" };
  }
}

/**
 * GET /api/ingest-nodes/sessions/:id: may this running session go on? Its
 * current output keys and its key's current SRT passphrase if so (the node ends
 * a stream that came in with another one; null for a phone's session, as at the
 * open). "revoked" when it ended, its key was deleted, turned off or rotated,
 * the plan is gone (not past_due), or the account is banned or deleted. The node
 * then ends the stream. It keeps the stream on anything else, so an error is
 * never answered as "revoked".
 */
export async function checkSession(
  nodeId: string,
  sessionId: string,
): Promise<
  | { ok: true; output_keys: string[]; srt_passphrase: string | null }
  | { ok: false; reason: "revoked" | "failed" }
  | { ok: false; reason: "too_many_requests"; retryAfterSeconds: number }
> {
  const context = "ingest-nodes.check-session";
  const wait = checkRequests.take(nodeId);
  if (wait !== null) return { ok: false, reason: "too_many_requests", retryAfterSeconds: wait };

  let session: Awaited<ReturnType<typeof getValidIngestSession>>;
  try {
    session = await getValidIngestSession(supabase, sessionId, nodeId, CLOUD_OBS_PRODUCT);
    if (session && !(await accountMayKeepSessions(session.user_id))) session = null;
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
  return { ok: true, output_keys: outputs.data.map((o) => o.output_key), srt_passphrase: session.srt_passphrase };
}

/**
 * POST /api/ingest-nodes/sessions/:id/end
 * → true, also when it had already ended
 * → false when no session with this id was opened by this node
 *
 * The node's first report is announced, also when a rotated or turned off key
 * had ended the session in the database: this is when its stream stops.
 */
export async function endSession(
  nodeId: string,
  id: string,
  bitrate: number | null,
  reason?: IngestSessionEndReason,
): Promise<boolean> {
  const ended = await endIngestSession(supabase, id, nodeId, bitrate === null ? null : Math.round(bitrate));
  if (!ended) return false;

  if (ended.firstReport) announceEnded(nodeId, id, ended.user_id, reason);
  else void endIngestSessionOnWsServer(id);
  return true;
}

/** Tells ws-server and the owner. The auto-switcher drops the session at once
 *  instead of waiting for its stats to time out. `reason`: the node said why. */
function announceEnded(nodeId: string, sessionId: string, userId: string, reason?: IngestSessionEndReason): void {
  void endIngestSessionOnWsServer(sessionId);
  void postInternalBroadcast(userId, "streamwizard.ingest_session_ended", {
    session_id: sessionId,
    node_id: nodeId,
    ...(reason ? { reason } : {}),
  });
}

/**
 * POST /api/ingest-nodes/me/sessions/end-open: ends every session the node
 * had open at `requestedAt`, left by a run that stopped without ending them. The
 * node calls it at start, before it takes any streamer. Returns how many.
 */
export async function endOpenSessions(nodeId: string, requestedAt: Date): Promise<number> {
  const ended = await endOpenIngestSessionsForNode(supabase, nodeId, requestedAt);
  for (const session of ended) announceEnded(nodeId, session.id, session.user_id);
  return ended.length;
}
