import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { userHasActiveSubscription } from "../subscriptions/subscriptions";
import { withMetrics } from "../../lib/with-metrics";

type DBClient = SupabaseClient<Database>;

/** A row of `ingest_stream_keys`, as `selectIngestKeys` and `createIngestKeyWithOutputKey` return it. */
export type IngestStreamKey = Database["public"]["Tables"]["ingest_stream_keys"]["Row"];
/**
 * A row of `ingest_output_keys` with its ingest key's label, as `selectOutputKeys`
 * and `rotateOutputKeySecret` return it. A feed is named after its ingest key.
 */
export type IngestOutputKey = Omit<Database["public"]["Tables"]["ingest_output_keys"]["Row"], "label"> & { label: string };

// Explicit columns: ingest_output_keys.label is unused and dropped later (SW-534), so `*` would clash with the spread label.
const OUTPUT_KEY_WITH_LABEL =
  "id, user_id, key_id, output_key, is_active, created_at, last_used_at, ...ingest_stream_keys!inner(label)";

/** "swl": StreamWizard Live, the phone app's own protocol. */
export type IngestProtocol = "rtmp" | "srt" | "srtla" | "swl";

export interface StreamKeyOwner {
  user_id: string;
  key_id: string;
  /** Human label of the key ("Camera 1"). */
  label: string;
  /** The key's SRT passphrase (SWIRL-502), null for none. A secret: never logged. */
  srt_passphrase: string | null;
}

/**
 * Validate a stream key and return its owner. Used by the ingest control plane
 * on every connect. Mirrors getIrlCollectorTokenUserId in ./irl.ts.
 *
 * The key must be active and its owner must hold a plan for `productId` that
 * may start things (active or trialing, period not over). Null otherwise, the
 * same answer as for an unknown key. Throws when a query fails, so a database
 * error is never taken for a bad key.
 */
export async function getStreamKeyOwner(
  client: DBClient,
  streamKey: string,
  productId: string,
): Promise<StreamKeyOwner | null> {
  const { data, error } = await client
    .from("ingest_stream_keys")
    .select("id, user_id, label, srt_passphrase")
    .eq("stream_key", streamKey)
    .eq("is_active", true)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;
  // Not getUserActiveSubscriptionId: it reads a failed query as "no plan".
  if (!(await userHasActiveSubscription(client, data.user_id, productId))) return null;
  return { user_id: data.user_id, key_id: data.id, label: data.label, srt_passphrase: data.srt_passphrase ?? null };
}

/**
 * The user's active ingest keys, oldest first; with `keyId` only that key
 * (none when it isn't the user's or is off). The Live phone app names a key
 * by id; the stream_key value stays server-side.
 */
export async function listActiveIngestKeysForUser(client: DBClient, userId: string, keyId?: string) {
  let query = client
    .from("ingest_stream_keys")
    .select("id, label, stream_key")
    .eq("user_id", userId)
    .eq("is_active", true);
  if (keyId !== undefined) query = query.eq("id", keyId);
  return query.order("created_at").order("id");
}

/**
 * Turns all of a user's ingest keys on or off (keys are never deleted here).
 * Only rows that change are written; returns their ids. Throws on error.
 */
export async function setIngestKeysActiveForUser(client: DBClient, userId: string, active: boolean): Promise<string[]> {
  const { data, error } = await client
    .from("ingest_stream_keys")
    .update({ is_active: active })
    .eq("user_id", userId)
    .eq("is_active", !active)
    .select("id");
  if (error) throw error;
  return (data ?? []).map((row) => row.id);
}

export async function touchStreamKey(client: DBClient, streamKey: string): Promise<void> {
  await client
    .from("ingest_stream_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("stream_key", streamKey);
}

export interface IngestSessionInsert {
  user_id: string;
  key_id: string;
  protocol: IngestProtocol;
  remote_ip?: string | null;
  /** The ingest node that opened it (rest-api takes it from the node's key). */
  node_id: string;
  /** live_sessions.id of a "swl" session. At most one open row per live session and node. */
  live_session_id?: string | null;
}

/** Open a session row when a stream is authorized; returns the new session id. */
export const insertIngestSession = withMetrics(
  "ingest_sessions",
  "insert",
  async (client: DBClient, data: IngestSessionInsert) =>
    client.from("ingest_sessions").insert(data).select("id").single(),
);

/**
 * Ends this node's open rows of a live session (a retried authorize, or a
 * node that restarted and lost them). Another node's rows are left alone: a
 * node only ends what it opened. Returns the rows it ended.
 */
export const endOpenIngestSessionsForLiveSession = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, liveSessionId: string, nodeId: string) =>
    client
      .from("ingest_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("live_session_id", liveSessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .select("id, user_id, node_id"),
);

/**
 * Ends every open row of this node: it calls this once at start-up, so a
 * crash or restart leaves no row open. Returns the rows it ended.
 *
 * Only rows started before this call: an attempt the node gave up on (timed
 * out) can still run after the node starts serving, and must not end a
 * session of the new run. Assumes one ingest process per node key: a second
 * process with the same key would end the first one's live sessions.
 */
export const endOpenIngestSessionsForNode = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, nodeId: string) => {
    const now = new Date().toISOString();
    return client
      .from("ingest_sessions")
      .update({ ended_at: now })
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .lt("started_at", now)
      .select("id, user_id, node_id");
  },
);

/** OBS output keys an authorized ingest key pushes to (active ones only). */
export const getOutputKeysForKey = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, keyId: string) =>
    client.from("ingest_output_keys").select("output_key").eq("key_id", keyId).eq("is_active", true),
);

/**
 * Every active OBS output key of an account, whichever stream key it hangs
 * under, oldest first (a stable order, so a caller can compare two reads).
 * What a plugin session may receive: the plugin is the account's OBS, not
 * one stream key's. `id` and the ingest key's `label` name a feed to the plugin
 * (never the key).
 */
export const getActiveOutputKeysForUser = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, userId: string) =>
    client
      .from("ingest_output_keys")
      .select("id, output_key, ...ingest_stream_keys!inner(label)")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
);

const closeOpenSessionForNode = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, sessionId: string, nodeId: string, lastBitrateKbps: number | null) =>
    client
      .from("ingest_sessions")
      .update({ ended_at: new Date().toISOString(), last_bitrate_kbps: lastBitrateKbps })
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .is("ended_at", null)
      .select("user_id"),
);

const selectSessionOwnerForNode = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, sessionId: string, nodeId: string) =>
    client.from("ingest_sessions").select("user_id").eq("id", sessionId).eq("node_id", nodeId).maybeSingle(),
);

/**
 * Ends one of the node's sessions. The first call sets ended_at and the last
 * bitrate; later calls change nothing (endedNow: false). null when no session
 * with this id was opened by this node, the same as a missing one.
 */
export async function endIngestSession(
  client: DBClient,
  sessionId: string,
  nodeId: string,
  lastBitrateKbps: number | null,
): Promise<{ user_id: string; endedNow: boolean } | null> {
  const closed = await closeOpenSessionForNode(client, sessionId, nodeId, lastBitrateKbps);
  if (closed.error) throw closed.error;
  if (closed.data?.[0]) return { user_id: closed.data[0].user_id, endedNow: true };

  const existing = await selectSessionOwnerForNode(client, sessionId, nodeId);
  if (existing.error) throw existing.error;
  return existing.data ? { user_id: existing.data.user_id, endedNow: false } : null;
}

export interface NodeIngestSessionState {
  user_id: string;
  key_id: string;
  ended_at: string | null;
  key_is_active: boolean;
  /** The key's current SRT passphrase, null for none. A secret: never logged. */
  srt_passphrase: string | null;
}

/**
 * One of the node's sessions with its stream key's state, for the node's
 * periodic re-check (SWIRL-457). null when no session with this id was opened
 * by this node. Throws on error.
 */
export async function getIngestSessionStateForNode(
  client: DBClient,
  sessionId: string,
  nodeId: string,
): Promise<NodeIngestSessionState | null> {
  const { data, error } = await client
    .from("ingest_sessions")
    .select("user_id, key_id, ended_at, ingest_stream_keys!inner(is_active, srt_passphrase)")
    .eq("id", sessionId)
    .eq("node_id", nodeId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const key = Array.isArray(data.ingest_stream_keys) ? data.ingest_stream_keys[0] : data.ingest_stream_keys;
  return {
    user_id: data.user_id,
    key_id: data.key_id,
    ended_at: data.ended_at,
    key_is_active: key?.is_active === true,
    srt_passphrase: key?.srt_passphrase ?? null,
  };
}

/** Owners of the node's own sessions among `sessionIds`. Ids that are unknown
 *  or belong to another node are simply absent from the map. */
export async function getIngestSessionOwnersForNode(
  client: DBClient,
  sessionIds: string[],
  nodeId: string,
): Promise<Map<string, string>> {
  if (sessionIds.length === 0) return new Map();
  const { data, error } = await client
    .from("ingest_sessions")
    .select("id, user_id")
    .in("id", sessionIds)
    .eq("node_id", nodeId);
  if (error) throw error;
  return new Map((data ?? []).map((r) => [r.id, r.user_id]));
}

/** Ids of the user's open ingest sessions (ended_at null). */
export const listOpenIngestSessionIdsForUser = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, userId: string) =>
    client.from("ingest_sessions").select("id").eq("user_id", userId).is("ended_at", null),
);

export interface IngestSessionRoute {
  user_id: string;
  node_id: string | null;
  key_id: string;
  label: string | null;
  ended_at: string | null;
}

/** What ws-server needs to route a live sample when its in-memory session
 *  registry has no entry (after a restart, or on another replica). */
export async function getIngestSessionRoute(client: DBClient, sessionId: string): Promise<IngestSessionRoute | null> {
  const { data, error } = await client
    .from("ingest_sessions")
    .select("user_id, node_id, key_id, ended_at, ingest_stream_keys(label)")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const key = Array.isArray(data.ingest_stream_keys) ? data.ingest_stream_keys[0] : data.ingest_stream_keys;
  return {
    user_id: data.user_id,
    node_id: data.node_id,
    key_id: data.key_id,
    label: key?.label ?? null,
    ended_at: data.ended_at,
  };
}

export interface IngestSessionStatsInsert {
  session_id: string;
  user_id: string;
  protocol: IngestProtocol;
  recorded_at: string;
  kbps?: number | null;
  mbps_recv_rate?: number | null;
  mbps_bandwidth?: number | null;
  rtt_ms?: number | null;
  pkt_recv_loss?: number | null;
  pkt_recv_drop?: number | null;
  pkt_recv_retrans?: number | null;
  pkt_recv_loss_total?: number | null;
  byte_recv_total?: number | null;
}

/** Bulk-insert a batch of buffered quality samples in one round trip. */
export const insertIngestSessionStatsBatch = withMetrics(
  "ingest_session_stats",
  "insert",
  async (client: DBClient, rows: IngestSessionStatsInsert[]) => client.from("ingest_session_stats").insert(rows),
);

// ── Streamer-facing key management ───────────────────────────────────────────
// Ingest keys (what a phone/encoder publishes to) and their OBS output keys
// (what OBS pulls). Both are service-role only: the tables hold live secrets,
// so the web app reaches them through admin-client actions, never RLS.

export const selectIngestKeyForUser = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, id: string, userId: string) =>
    client.from("ingest_stream_keys").select("label, stream_key, is_active").eq("id", id).eq("user_id", userId).maybeSingle(),
);

export const selectIngestKeys = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, userId: string) =>
    client.from("ingest_stream_keys").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
);

/** A past or running stream of a key, for the stream keys page. No remote IP. */
export type RecentIngestSession = Pick<
  Database["public"]["Tables"]["ingest_sessions"]["Row"],
  "id" | "key_id" | "protocol" | "started_at" | "ended_at" | "last_bitrate_kbps"
>;

/** The user's newest SRT/SRTLA sessions (other apps, not the Live app), newest first. */
export const selectRecentIngestSessions = withMetrics(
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

/** create_ingest_key's error when the user already holds as many keys as their plan allows. */
export const STREAM_KEY_LIMIT_ERROR = "stream_key_limit";

/**
 * Creates a stream key and the output key OBS pulls it with, in one
 * transaction, if the user's plan allows another key (`max_stream_keys`,
 * default 1). Over the limit the error's message is STREAM_KEY_LIMIT_ERROR.
 */
export const createIngestKeyWithOutputKey = withMetrics(
  "ingest_stream_keys",
  "insert",
  async (client: DBClient, values: { user_id: string; label: string; stream_key: string; output_key: string }) =>
    client.rpc("create_ingest_key", {
      p_user_id: values.user_id,
      p_label: values.label,
      p_stream_key: values.stream_key,
      p_output_key: values.output_key,
    }),
);

export const rotateIngestKeySecret = withMetrics(
  "ingest_stream_keys",
  "update",
  async (client: DBClient, id: string, userId: string, streamKey: string) =>
    client
      .from("ingest_stream_keys")
      .update({ stream_key: streamKey })
      .eq("id", id)
      .eq("user_id", userId)
      .select("*")
      .single(),
);

/** Sets or clears (null) a key's SRT passphrase (SWIRL-502); the updated row. */
export const setIngestKeySrtPassphrase = withMetrics(
  "ingest_stream_keys",
  "update",
  async (client: DBClient, id: string, userId: string, passphrase: string | null) =>
    client
      .from("ingest_stream_keys")
      .update({ srt_passphrase: passphrase })
      .eq("id", id)
      .eq("user_id", userId)
      .select("*")
      .single(),
);

// A node that crashes never sets ended_at, so an open row alone isn't proof of
// a stream: it must have started or sent stats within this window. Nodes post
// stats about every 30 s; if posting stalls longer, a live key becomes deletable.
const OPEN_SESSION_QUIET_MS = 5 * 60 * 1000;

/** True while a stream is using the key: an unended session that is new or still sending stats. */
export const ingestKeyHasOpenSession = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, keyId: string, userId: string, now: number = Date.now()) => {
    const since = new Date(now - OPEN_SESSION_QUIET_MS).toISOString();
    // A Live app session the phone just opened, before media (and an
    // ingest_sessions row) arrives. Later the ingest session covers it.
    const { count: fresh, error: liveError } = await client
      .from("live_sessions")
      .select("id", { count: "exact", head: true })
      .eq("key_id", keyId)
      .eq("user_id", userId)
      .is("ended_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date(now).toISOString())
      .gt("created_at", since);
    if (liveError) return { open: false, error: liveError };
    if ((fresh ?? 0) > 0) return { open: true, error: null };

    const { data: sessions, error } = await client
      .from("ingest_sessions")
      .select("id, started_at")
      .eq("key_id", keyId)
      .eq("user_id", userId)
      .is("ended_at", null);
    if (error || !sessions?.length) return { open: false, error };
    if (sessions.some((s) => Date.parse(s.started_at) > now - OPEN_SESSION_QUIET_MS)) return { open: true, error: null };
    const { count, error: statsError } = await client
      .from("ingest_session_stats")
      .select("id", { count: "exact", head: true })
      .in("session_id", sessions.map((s) => s.id))
      .gt("recorded_at", since);
    return { open: (count ?? 0) > 0, error: statsError };
  },
);

export const deleteIngestKey = withMetrics(
  "ingest_stream_keys",
  "delete",
  async (client: DBClient, id: string, userId: string) =>
    client.from("ingest_stream_keys").delete().eq("id", id).eq("user_id", userId),
);

export const insertOutputKey = withMetrics(
  "ingest_output_keys",
  "insert",
  async (client: DBClient, values: { user_id: string; key_id: string; output_key: string }) =>
    client.from("ingest_output_keys").insert(values).select("*").single(),
);

export const selectOutputKeys = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, userId: string, keyId?: string) => {
    const query = client.from("ingest_output_keys").select(OUTPUT_KEY_WITH_LABEL).eq("user_id", userId);
    return (keyId ? query.eq("key_id", keyId) : query).order("created_at", { ascending: false });
  },
);

export const rotateOutputKeySecret = withMetrics(
  "ingest_output_keys",
  "update",
  async (client: DBClient, id: string, userId: string, outputKey: string) =>
    client
      .from("ingest_output_keys")
      .update({ output_key: outputKey })
      .eq("id", id)
      .eq("user_id", userId)
      .select(OUTPUT_KEY_WITH_LABEL)
      .single(),
);

export const deleteOutputKey = withMetrics(
  "ingest_output_keys",
  "delete",
  async (client: DBClient, id: string, userId: string) =>
    client.from("ingest_output_keys").delete().eq("id", id).eq("user_id", userId),
);
