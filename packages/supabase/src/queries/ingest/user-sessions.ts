import type { SupabaseClient } from "@supabase/supabase-js";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// What an account asks about its own streams. Service-role client only, so
// every function takes the user id. Opening and ending is in ./ingest, a node's
// questions are in ./node-sessions.

const selectOpenSessionIds = withMetrics("ingest_sessions", "select", async (client: DBClient, userId: string) =>
  client.from("ingest_sessions").select("id").eq("user_id", userId).is("ended_at", null),
);

/** Ids of the user's open ingest sessions. Throws on error. */
export async function listOpenIngestSessionIdsForUser(client: DBClient, userId: string): Promise<string[]> {
  const { data, error } = await selectOpenSessionIds(client, userId);
  if (error) throw error;
  return (data ?? []).map((row) => row.id);
}

const selectSessionSince = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, userId: string, since: Date) =>
    client
      .from("ingest_sessions")
      .select("id")
      .eq("user_id", userId)
      .or(`ended_at.is.null,ended_at.gt.${since.toISOString()}`)
      .limit(1),
);

/** Whether the user has an ingest session that is open or ended after `since`. Throws on error. */
export async function hasIngestSessionSince(client: DBClient, userId: string, since: Date): Promise<boolean> {
  const { data, error } = await selectSessionSince(client, userId, since);
  if (error) throw error;
  return data.length > 0;
}

/** A past or running stream of a key, for the stream keys page. No remote IP. */
export type RecentIngestSession = Pick<
  Database["public"]["Tables"]["ingest_sessions"]["Row"],
  "id" | "key_id" | "protocol" | "started_at" | "ended_at" | "last_bitrate_kbps"
>;

const selectRecentSessions = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, userId: string, limit: number) =>
    client
      .from("ingest_sessions")
      .select("id, key_id, protocol, started_at, ended_at, last_bitrate_kbps")
      .eq("user_id", userId)
      .in("protocol", ["srt", "srtla"])
      .order("started_at", { ascending: false })
      .limit(limit),
);

/** The user's newest SRT/SRTLA sessions (other apps, not the Live app), newest first. Throws on error. */
export async function listRecentIngestSessions(
  client: DBClient,
  userId: string,
  limit: number,
): Promise<RecentIngestSession[]> {
  const { data, error } = await selectRecentSessions(client, userId, limit);
  if (error) throw error;
  return data ?? [];
}

// A node that crashes never sets ended_at, so an open row alone isn't proof of
// a stream: it must have started or sent stats within this window. Nodes post
// stats about every 30 s; if posting stalls longer, a key in use becomes deletable.
const OPEN_SESSION_QUIET_MS = 5 * 60 * 1000;

const selectOpenSessionsOfKey = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, keyId: string, userId: string) =>
    client
      .from("ingest_sessions")
      .select("id, started_at")
      .eq("key_id", keyId)
      .eq("user_id", userId)
      .is("ended_at", null),
);

const selectStatsSince = withMetrics(
  "ingest_session_stats",
  "select",
  async (client: DBClient, sessionIds: string[], since: string) =>
    client.from("ingest_session_stats").select("id").in("session_id", sessionIds).gt("recorded_at", since).limit(1),
);

const selectOpenLiveSessionsOfKeySince = withMetrics(
  "live_sessions",
  "select",
  async (client: DBClient, keyId: string, userId: string, since: string, now: string) =>
    client
      .from("live_sessions")
      .select("id")
      .eq("key_id", keyId)
      .eq("user_id", userId)
      .is("ended_at", null)
      .is("revoked_at", null)
      .gt("expires_at", now)
      .gt("created_at", since)
      .limit(1),
);

/** True while a stream is using the key: an open session that is new or still sending stats. Throws on error. */
export async function ingestKeyHasOpenSession(
  client: DBClient,
  keyId: string,
  userId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const quietSince = now - OPEN_SESSION_QUIET_MS;
  const since = new Date(quietSince).toISOString();

  const open = await selectOpenSessionsOfKey(client, keyId, userId);
  if (open.error) throw open.error;
  const sessions = open.data ?? [];
  if (sessions.some((session) => Date.parse(session.started_at) > quietSince)) return true;
  if (sessions.length > 0) {
    const stats = await selectStatsSince(client, sessions.map((session) => session.id), since);
    if (stats.error) throw stats.error;
    if (stats.data?.length) return true;
  }

  // A Live app session the phone just opened, before media (and an
  // ingest_sessions row) arrives. Later the ingest session covers it.
  const live = await selectOpenLiveSessionsOfKeySince(client, keyId, userId, since, new Date(now).toISOString());
  // undefined_table, by Postgres or by PostgREST: a database without Live sessions yet.
  if (live.error?.code === "42P01" || live.error?.code === "PGRST205") return false;
  if (live.error) throw live.error;
  return (live.data ?? []).length > 0;
}
