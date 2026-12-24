import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";
import { usersWithActiveSubscription } from "../subscriptions/subscriptions";

type DBClient = SupabaseClient<Database>;

// What an ingest node asks about the sessions it has open. Opening and ending
// a single session is in ./ingest.

const selectOpenSessionWithKey = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, sessionId: string, nodeId: string) =>
    client
      .from("ingest_sessions")
      .select("user_id, key_id, stream_key_prefix, ingest_stream_keys(is_active, stream_key_prefix)")
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .maybeSingle(),
);

/**
 * The node's own session if it could be opened again right now: still open, on
 * a key that is active and not rotated since, by an owner who holds a plan for
 * `productId` that may start things (the rule of `getStreamKeyOwner`). Null
 * otherwise. Deleting a key deletes its sessions, so that is null too.
 *
 * Throws when a query fails, so a database error never ends a stream.
 */
export async function getValidIngestSession(
  client: DBClient,
  sessionId: string,
  nodeId: string,
  productId: string,
): Promise<{ user_id: string; key_id: string } | null> {
  const { data, error } = await selectOpenSessionWithKey(client, sessionId, nodeId);
  if (error) throw error;
  if (!data?.ingest_stream_keys.is_active) return null;
  // Null on sessions opened before the prefix was stored: nothing to compare.
  if (data.stream_key_prefix !== null && data.stream_key_prefix !== data.ingest_stream_keys.stream_key_prefix) {
    return null;
  }
  if (!(await usersWithActiveSubscription(client, [data.user_id], productId)).has(data.user_id)) return null;
  return { user_id: data.user_id, key_id: data.key_id };
}

const closeOpenSessionsForNode = withMetrics("ingest_sessions", "update", async (client: DBClient, nodeId: string) =>
  client
    .from("ingest_sessions")
    .update({ ended_at: new Date().toISOString() })
    .eq("node_id", nodeId)
    .is("ended_at", null)
    .select("id, user_id"),
);

/** Ends every session the node still has open; returns the ones it ended. Throws on error. */
export async function endOpenIngestSessionsForNode(
  client: DBClient,
  nodeId: string,
): Promise<{ id: string; user_id: string }[]> {
  const { data, error } = await closeOpenSessionsForNode(client, nodeId);
  if (error) throw error;
  return data ?? [];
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
