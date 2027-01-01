import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";
import { usersWithPlan } from "../subscriptions/subscriptions";
import { isLiveSessionOpen } from "./live-sessions";
import { NO_SRT_PASSPHRASE, readSrtPassphrase, SRT_PASSPHRASE_COLUMNS } from "./srt-passphrase";

type DBClient = SupabaseClient<Database>;

// What an ingest node asks about the sessions it has open. Opening and ending
// a single session is in ./ingest.

const selectOpenSessionWithKey = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, sessionId: string, nodeId: string) => {
    const withPassphrase = await client
      .from("ingest_sessions")
      .select(
        `user_id, key_id, protocol, stream_key_prefix, live_session_id, ingest_stream_keys(is_active, stream_key_prefix, ${SRT_PASSPHRASE_COLUMNS})`,
      )
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .maybeSingle();
    // undefined_column: a database without live sessions and passphrases yet.
    if (withPassphrase.error?.code !== "42703") return withPassphrase;
    const { data, error } = await client
      .from("ingest_sessions")
      .select("user_id, key_id, protocol, stream_key_prefix, ingest_stream_keys(is_active, stream_key_prefix)")
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .maybeSingle();
    return {
      data: data && {
        ...data,
        live_session_id: null,
        ingest_stream_keys: { ...data.ingest_stream_keys, ...NO_SRT_PASSPHRASE },
      },
      error,
    };
  },
);

export interface ValidIngestSession {
  user_id: string;
  key_id: string;
  /**
   * The key's current SRT passphrase, decrypted; null for none, and for a "swl"
   * session, which has no use for it. A secret: never logged.
   */
  srt_passphrase: string | null;
}

/**
 * The node's own session if it may go on: still open, on a key that is active
 * and not rotated since, by an owner who holds a plan for `productId` that
 * counts (past_due too, as in `getStreamKeyOwner`), and for a "swl" session while
 * its live session is open. Null otherwise, also once that live session was
 * cleaned up. Deleting a key deletes its sessions, so that is null too.
 *
 * Throws when a query fails or the passphrase can't be decrypted, so neither
 * ends a stream.
 */
export async function getValidIngestSession(
  client: DBClient,
  sessionId: string,
  nodeId: string,
  productId: string,
): Promise<ValidIngestSession | null> {
  const { data, error } = await selectOpenSessionWithKey(client, sessionId, nodeId);
  if (error) throw error;
  if (!data?.ingest_stream_keys.is_active) return null;
  const key = data.ingest_stream_keys;
  // Null on sessions opened before the prefix was stored: nothing to compare.
  if (data.stream_key_prefix !== null && data.stream_key_prefix !== key.stream_key_prefix) return null;
  const isPhone = data.protocol === "swl";
  if (isPhone && (data.live_session_id === null || !(await isLiveSessionOpen(client, data.live_session_id)))) return null;
  if (!(await usersWithPlan(client, [data.user_id], productId)).has(data.user_id)) return null;
  return {
    user_id: data.user_id,
    key_id: data.key_id,
    srt_passphrase: isPhone ? null : readSrtPassphrase(key),
  };
}

const selectSessionState = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, sessionId: string, nodeId: string) =>
    client
      .from("ingest_sessions")
      .select("user_id, ended_at, protocol, live_sessions(ended_at, revoked_at, expires_at)")
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .maybeSingle(),
);

/**
 * Whose session it is and when it ended (null: still open), ended ones
 * included: a phone's request can reach the node just after its stream ended.
 * A "swl" session is over as soon as its live session is, also while the node
 * hasn't reported its end. null when no session with this id was opened by this
 * node, or its live session was cleaned up. Throws on error.
 */
export async function getIngestSessionStateForNode(
  client: DBClient,
  sessionId: string,
  nodeId: string,
): Promise<{ user_id: string; ended_at: string | null } | null> {
  const { data, error } = await selectSessionState(client, sessionId, nodeId);
  if (error) throw error;
  if (!data) return null;
  const { user_id, ended_at, protocol, live_sessions: live } = data;
  if (protocol !== "swl") return { user_id, ended_at };
  if (!live) return null;
  const ends = [ended_at, live.ended_at, live.revoked_at, live.expires_at].flatMap((end) => (end ? [Date.parse(end)] : []));
  const first = Math.min(...ends);
  return { user_id, ended_at: first <= Date.now() ? new Date(first).toISOString() : null };
}

const closeOpenSessionsForLiveSession = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, liveSessionId: string, nodeId: string, startedBefore: Date) =>
    client
      .from("ingest_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("live_session_id", liveSessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .lt("started_at", startedBefore.toISOString())
      .select("id, user_id"),
);

/**
 * Ends this node's open rows of a live session (a call repeated after a lost
 * answer, or a node that restarted). Another node's rows are left alone: a node
 * only ends what it opened. `startedBefore`: when the node asked, so a call that
 * is overtaken leaves the row of the later one alone. Returns the ones it ended.
 * Throws on error.
 */
export async function endOpenIngestSessionsForLiveSession(
  client: DBClient,
  liveSessionId: string,
  nodeId: string,
  startedBefore: Date,
): Promise<{ id: string; user_id: string }[]> {
  const { data, error } = await closeOpenSessionsForLiveSession(client, liveSessionId, nodeId, startedBefore);
  if (error) throw error;
  return data ?? [];
}

const closeOpenSessionsForNode = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, nodeId: string, startedBefore: Date) =>
    client
      .from("ingest_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .lt("started_at", startedBefore.toISOString())
      .select("id, user_id"),
);

/**
 * Ends every session the node still has open from before `startedBefore` (when
 * it asked): a call the database gets to late leaves the streams that came in
 * since alone. Returns the ones it ended. Throws on error.
 */
export async function endOpenIngestSessionsForNode(
  client: DBClient,
  nodeId: string,
  startedBefore: Date,
): Promise<{ id: string; user_id: string }[]> {
  const { data, error } = await closeOpenSessionsForNode(client, nodeId, startedBefore);
  if (error) throw error;
  return data ?? [];
}

/** Which of these sessions have ended. One without a row is left out: nobody knows about it. Throws on error. */
export async function getEndedIngestSessionIds(client: DBClient, sessionIds: string[]): Promise<Set<string>> {
  const { data, error } = await client.from("ingest_sessions").select("id").in("id", sessionIds).not("ended_at", "is", null);
  if (error) throw error;
  return new Set(data.map((row) => row.id));
}

/** The node of every open session, by session id. A session without a node is left out. Throws on error. */
export async function getNodesOfOpenIngestSessions(client: DBClient): Promise<Map<string, string>> {
  const rows = await fetchAllPages((from, to) =>
    client
      .from("ingest_sessions")
      .select("id, node_id")
      .is("ended_at", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return new Map(rows.flatMap((row) => (row.node_id ? [[row.id, row.node_id] as const] : [])));
}
