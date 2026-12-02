import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  endIngestSession,
  getOutputKeysForKey,
  getStreamKeyOwner,
  insertIngestSession,
  touchStreamKey,
} from "@repo/supabase/queries/ingest/ingest";
import { TtlCache } from "@repo/ttl-cache";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { endIngestSessionOnWsServer, postInternalBroadcast, registerIngestSessionOnWs } from "@/lib/ws-server";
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
}

/**
 * POST /api/ingest-nodes/sessions: authorizes a stream key and opens a
 * session on the calling node. "invalid_key" for an unknown or inactive key
 * or an owner without a plan (the node rejects the streamer), "rate_limited"
 * for such a key over the node's miss limit, "failed" when the database can't
 * answer (not a miss).
 *
 * Latency matters: the media plane gives up after 5s.
 */
export async function openSession(
  nodeId: string,
  input: OpenIngestSessionInput,
): Promise<{ ok: true; session: OpenedSession } | { ok: false; reason: "rate_limited" | "invalid_key" | "failed" }> {
  const { protocol, stream_key, remote_ip } = input;

  const owner = await getStreamKeyOwner(supabase, stream_key, "cloud_obs").catch((error: unknown) => {
    reportError(error, "ingest-sessions.key-lookup");
    return undefined;
  });
  if (owner === undefined) return { ok: false, reason: "failed" }; // a database error is not a miss
  if (!owner) return { ok: false, reason: countMiss(nodeId) };

  void touchStreamKey(supabase, stream_key).catch(() => {});

  const [inserted, outputs] = await Promise.all([
    insertIngestSession(supabase, {
      user_id: owner.user_id,
      key_id: owner.key_id,
      protocol,
      remote_ip: remote_ip ?? null,
      node_id: nodeId,
    }),
    getOutputKeysForKey(supabase, owner.key_id),
  ]);
  if (inserted.error || !inserted.data) {
    return { ok: false, reason: "failed" };
  }
  const sessionId = inserted.data.id;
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
    },
  };
}

/**
 * POST /api/ingest-nodes/sessions/:id/end
 * → true, also when it had already ended
 * → false when no session with this id was opened by this node
 */
export async function endSession(nodeId: string, id: string, bitrate: number | null): Promise<boolean> {
  const ended = await endIngestSession(supabase, id, nodeId, bitrate === null ? null : Math.round(bitrate));
  if (!ended) return false;

  void endIngestSessionOnWsServer(id);
  if (ended.endedNow) {
    // The node used to send this itself. The auto-switcher drops the session
    // at once instead of waiting for its stats to time out.
    void postInternalBroadcast(ended.user_id, "streamwizard.ingest_session_ended", { session_id: id, node_id: nodeId });
  }
  return true;
}
