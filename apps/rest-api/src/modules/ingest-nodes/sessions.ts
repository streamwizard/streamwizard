import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  endIngestSession,
  endOpenIngestSessionsForLiveSession,
  endOpenIngestSessionsForNode,
  getIngestSessionStateForNode,
  getOutputKeysForKey,
  getStreamKeyOwner,
  insertIngestSession,
  touchStreamKey,
  type IngestSessionInsert,
} from "@repo/supabase/queries/ingest/ingest";
import { TtlCache } from "@repo/ttl-cache";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { TokenBucketLimiter } from "@/lib/token-bucket";
import { endIngestSessionOnWsServer, postInternalBroadcast, registerIngestSessionOnWs } from "@/lib/ws-server";
import { findServableSession } from "@/modules/ingest-nodes/live-sessions";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import type { IngestSessionEndReason } from "@repo/schemas/ws-server";
import type { OpenIngestSessionInput } from "@/modules/ingest-nodes/schemas";

// An ingest node opens a session when a streamer connects and ends it when
// they leave. The node never names the user: it comes from the stream key on
// open and from the session row on end. A node can only end sessions it
// opened; another node's session gets the same 404 as a missing one.

/**
 * Stream keys that find nothing, per node, as an alarm and a brake on a node
 * probing keys (SWIRL-181 / SWIRL-324). 30 per 10-minute fixed window, from
 * the first miss, per rest-api replica. Only misses count: the key is looked
 * up first, and a miss is counted right after (no await in between, so
 * parallel requests can't slip past). Over the limit a miss gets 429 instead
 * of 403, is not counted and doesn't extend the window, and the first refusal
 * in a window is reported once.
 *
 * A key that is found is always served, whatever the miss count: keys are 32
 * random bytes, so serving them while a node is over its limit gives a prober
 * nothing, and refusing them would let junk keys (or one encoder retrying a
 * lapsed plan) take a node offline for every streamer.
 */
const KEY_MISS_LIMIT = 30;
const KEY_MISS_WINDOW_MS = 10 * 60 * 1000;
const keyMisses = new MissLimiter({ limit: KEY_MISS_LIMIT, windowMs: KEY_MISS_WINDOW_MS, maxEntries: 10_000 });
/**
 * Nodes whose current miss window has been reported. A counted miss starts or
 * fills a window, never one that is already over the limit, so it clears the
 * mark for the next window.
 */
const reportedNodes = new TtlCache<true>({ ttlMs: KEY_MISS_WINDOW_MS, maxEntries: 10_000 });

/** Tests only. */
export function resetKeyFailures(): void {
  keyMisses.clear();
  checkRequests.clear();
  reportedNodes.clear();
}

/** Counts a miss, or refuses it over the limit. Synchronous: call it right after the lookup. */
function countMiss(nodeId: string): "invalid_key" | "rate_limited" {
  if (!keyMisses.isBlocked(nodeId)) {
    keyMisses.recordMiss(nodeId);
    reportedNodes.delete(nodeId);
    return "invalid_key";
  }
  if (!reportedNodes.get(nodeId)) {
    reportedNodes.set(nodeId, true);
    // The node id only: never the stream key.
    reportError(new Error("ingest node over its stream key miss limit"), "ingest-sessions.key-miss-limit", {
      node_id: nodeId,
    });
  }
  return "rate_limited";
}

export interface OpenedSession {
  session_id: string;
  user_id: string;
  stream_key_id: string;
  label: string | null;
  output_keys: string[];
  /** The stream key's SRT passphrase (SWIRL-502); always null for swl. A secret: never logged. */
  srt_passphrase: string | null;
}

/**
 * A StreamWizard Live session's owner and key, when a node may serve it now
 * (the node lookup's rules: open, not expired, key active, plan held). The
 * phone's stream key was checked when the session was created. Throws when
 * the session or the plan can't be read.
 */
async function liveSessionOwner(nodeId: string, wireId: string) {
  const row = await findServableSession(nodeId, wireId);
  return row && { user_id: row.user_id, key_id: row.key_id, label: row.key_label, live_session_id: row.id };
}

/**
 * POST /api/ingest-nodes/sessions: authorizes a stream key, or a StreamWizard
 * Live session by its wire id, and opens a session on the calling node.
 * "invalid_key" for an unknown or inactive key or live session (the node
 * rejects the streamer), "rate_limited" for such a key or live session over
 * the node's miss limit, "failed" when the database can't answer (not a
 * miss). Unknown live sessions count against the node's limit like bad keys.
 *
 * Latency matters: the media plane gives up after 5s.
 */
export async function openSession(
  nodeId: string,
  input: OpenIngestSessionInput,
): Promise<{ ok: true; session: OpenedSession } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  const { protocol, remote_ip } = input;

  let owner: Awaited<ReturnType<typeof liveSessionOwner>> | Awaited<ReturnType<typeof getStreamKeyOwner>>;
  try {
    owner =
      input.protocol === "swl"
        ? await liveSessionOwner(nodeId, input.live_session_id)
        : await getStreamKeyOwner(supabase, input.stream_key, "cloud_obs");
  } catch (err) {
    // A database error is not a miss.
    reportError(err, "ingest-nodes.open-session", { node_id: nodeId });
    return { ok: false, reason: "failed" };
  }
  if (!owner) return { ok: false, reason: countMiss(nodeId) };
  if (input.protocol !== "swl") void touchStreamKey(supabase, input.stream_key).catch(() => {});

  const [sessionId, outputs] = await Promise.all([
    insertSessionRow({
      user_id: owner.user_id,
      key_id: owner.key_id,
      protocol,
      remote_ip: remote_ip ?? null,
      node_id: nodeId,
      live_session_id: "live_session_id" in owner ? owner.live_session_id : null,
    }),
    getOutputKeysForKey(supabase, owner.key_id),
  ]);
  if (!sessionId) return { ok: false, reason: "failed" };
  if (outputs.error) {
    // Don't leave an open session behind for a stream the node will reject.
    await endIngestSession(supabase, sessionId, nodeId, null).catch(() => {});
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
      srt_passphrase: "srt_passphrase" in owner ? owner.srt_passphrase : null,
    },
  };
}

/**
 * Inserts the session row; its id, or null on failure. For a live session,
 * this node's open row of it is ended first: a retried authorize (its answer
 * was lost) or a restarted node leaves one behind. Another node's row is left
 * alone (a node only ends what it opened); the unique index is per live
 * session and node. Two authorizes in parallel both get past the end, and
 * the index refuses the second insert (23505): that one ends the row the
 * first opened and inserts once more, so both answer normally.
 */
async function insertSessionRow(row: IngestSessionInsert): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    if (row.live_session_id) {
      const ended = await endOpenIngestSessionsForLiveSession(supabase, row.live_session_id, row.node_id);
      if (ended.error) return null;
      for (const r of ended.data ?? []) announceSessionEnded(r.id, r.user_id, r.node_id);
    }
    const inserted = await insertIngestSession(supabase, row);
    if (inserted.data) return inserted.data.id;
    if (!row.live_session_id || inserted.error?.code !== "23505" || attempt === 2) return null;
  }
}

/**
 * POST /api/ingest-nodes/sessions/:id/end
 * → true, also when it had already ended
 * → false when no session with this id was opened by this node
 */
export async function endSession(
  nodeId: string,
  id: string,
  bitrate: number | null,
  reason?: IngestSessionEndReason,
): Promise<boolean> {
  const ended = await endIngestSession(supabase, id, nodeId, bitrate === null ? null : Math.round(bitrate));
  if (!ended) return false;

  if (ended.endedNow) announceSessionEnded(id, ended.user_id, nodeId, reason);
  else void endIngestSessionOnWsServer(id);
  return true;
}

/**
 * POST /api/ingest-nodes/me/sessions/end-open
 * Ends every row this node left open (a crash or restart); the node calls it
 * at start-up, before it accepts a stream. → the number of rows it ended.
 */
export async function endOpenSessions(nodeId: string): Promise<{ ok: true; ended: number } | { ok: false }> {
  const ended = await endOpenIngestSessionsForNode(supabase, nodeId);
  if (ended.error) {
    reportError(ended.error, "ingest-nodes.end-open-sessions", { node_id: nodeId });
    return { ok: false };
  }
  const rows = ended.data ?? [];
  for (const r of rows) announceSessionEnded(r.id, r.user_id, r.node_id);
  return { ok: true, ended: rows.length };
}

/**
 * Load limit on the node's session re-checks, per node, before the database
 * read: the same 30 a second, bursts of 100, as the wire id lookups
 * (lookup-limits.ts). A 404 here is a normal answer (the key was revoked),
 * so misses are not counted.
 */
const checkRequests = new TokenBucketLimiter({ ratePerSecond: 30, burst: 100 });

/**
 * GET /api/ingest-nodes/sessions/:id: the node re-checks an open SRT/SRTLA
 * session while it relays (SWIRL-457). Served only while this node's session
 * is open, its stream key is active and its owner still holds the plan; the
 * output keys are those the open answered, read again now, with the key's
 * current SRT passphrase (the node ends a stream whose passphrase changed).
 * `id` is null when the path held no uuid. Both are secrets: never logged.
 */
export async function checkSession(
  nodeId: string,
  id: string | null,
): Promise<
  | { ok: true; output_keys: string[]; srt_passphrase: string | null }
  | { ok: false; reason: "not_found" | "failed" }
  | { ok: false; reason: "too_many_requests"; retryAfterSeconds: number }
> {
  const wait = checkRequests.take(`node:${nodeId}`);
  if (wait !== null) return { ok: false, reason: "too_many_requests", retryAfterSeconds: wait };
  if (!id) return { ok: false, reason: "not_found" };
  try {
    const row = await getIngestSessionStateForNode(supabase, id, nodeId);
    if (!row || row.ended_at || !row.key_is_active) return { ok: false, reason: "not_found" };
    // The plan is checked here too: losing it turns the keys off only on an admin change.
    if (!(await accountHasLiveAccess(row.user_id))) return { ok: false, reason: "not_found" };
    const outputs = await getOutputKeysForKey(supabase, row.key_id);
    if (outputs.error) throw outputs.error;
    return { ok: true, output_keys: (outputs.data ?? []).map((o) => o.output_key), srt_passphrase: row.srt_passphrase };
  } catch (err) {
    reportError(err, "ingest-nodes.check-session", { node_id: nodeId });
    return { ok: false, reason: "failed" };
  }
}

/**
 * POST /api/ingest-nodes/srt-passphrase (SWIRL-502): the SRT passphrase of a
 * stream key, which the node needs before the SRT handshake ends, so before it
 * can open a session. Same rules as the open: an unknown or inactive key, or
 * an owner without the plan, is a miss in the open's per-node miss limit.
 * Opens nothing and doesn't touch last_used_at. Never logs the key or the
 * passphrase.
 */
export async function lookupSrtPassphrase(
  nodeId: string,
  streamKey: string,
): Promise<{ ok: true; srt_passphrase: string | null } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  let owner: Awaited<ReturnType<typeof getStreamKeyOwner>>;
  try {
    owner = await getStreamKeyOwner(supabase, streamKey, "cloud_obs");
  } catch (err) {
    reportError(err, "ingest-nodes.srt-passphrase", { node_id: nodeId });
    return { ok: false, reason: "failed" };
  }
  if (!owner) return { ok: false, reason: countMiss(nodeId) };
  return { ok: true, srt_passphrase: owner.srt_passphrase };
}

/**
 * Tells ws-server a session ended, and the owner: the node used to send that
 * itself. The auto-switcher drops the session at once instead of waiting for
 * its stats to time out.
 */
function announceSessionEnded(id: string, userId: string, nodeId: string | null, reason?: IngestSessionEndReason): void {
  void endIngestSessionOnWsServer(id);
  void postInternalBroadcast(userId, "streamwizard.ingest_session_ended", {
    session_id: id,
    ...(nodeId ? { node_id: nodeId } : {}),
    ...(reason ? { reason } : {}),
  });
}
