import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  endIngestSession,
  getOutputKeysForKey,
  getStreamKeyOwner,
  insertIngestSession,
  touchStreamKey,
} from "@repo/supabase/queries/ingest/ingest";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { endIngestSessionOnWsServer, postInternalBroadcast, registerIngestSessionOnWs } from "@/lib/ws-server";
import type { OpenIngestSessionInput } from "@/modules/ingest-nodes/schemas";

// An ingest node opens a session when a streamer connects and ends it when
// they leave. The node never names the user: it comes from the stream key on
// open and from the session row on end. A node can only end sessions it
// opened; another node's session gets the same 404 as a missing one.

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
  const { protocol, stream_key, remote_ip } = input;

  let owner: Awaited<ReturnType<typeof getStreamKeyOwner>>;
  try {
    owner = await getStreamKeyOwner(supabase, stream_key, "cloud_obs");
  } catch (err) {
    // A database error is not a miss.
    reportError(err, "ingest-nodes.open-session", { node_id: nodeId });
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
