import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken } from "../../crypto";
import type { Database } from "../../types/supabase";
import { usersWithPlan } from "../subscriptions/subscriptions";
import { withMetrics } from "../../lib/with-metrics";
import { NO_SRT_PASSPHRASE, readSrtPassphrase, SRT_PASSPHRASE_COLUMNS } from "./srt-passphrase";

type DBClient = SupabaseClient<Database>;
type StreamKeyRow = Database["public"]["Tables"]["ingest_stream_keys"]["Row"];
type OutputKeyRow = Database["public"]["Tables"]["ingest_output_keys"]["Row"];

/** The columns of `ingest_stream_keys` the dashboard may see: never the key or its hash. */
const INGEST_STREAM_KEY_COLUMNS = "id, user_id, label, is_active, created_at, last_used_at, stream_key_prefix" as const;

/** An ingest key as the dashboard sees it. The key itself is only ever returned
 *  once, by `insertIngestKey` and `rotateIngestKeySecret`'s caller. */
export type IngestStreamKey = Pick<
  StreamKeyRow,
  "id" | "user_id" | "label" | "is_active" | "created_at" | "last_used_at" | "stream_key_prefix"
>;

/** What is read of `ingest_output_keys` to build an `IngestOutputKey`, with the name of its ingest key. */
const INGEST_OUTPUT_KEY_COLUMNS =
  "id, user_id, key_id, is_active, created_at, last_used_at, output_key, output_key_ciphertext, output_key_iv, output_key_tag, ingest_stream_keys!inner(label)" as const;

/** An output key, decrypted. Server-side only: the owner's dashboard gets it
 *  to build the OBS pull URL, the ingest node to accept the pull. */
export type IngestOutputKey = Pick<
  OutputKeyRow,
  "id" | "user_id" | "key_id" | "is_active" | "created_at" | "last_used_at"
> & {
  output_key: string;
  /** A feed is named after its ingest key. */
  label: string;
};

/** A just-created or rotated ingest key with its plaintext. Returned to the
 *  owner once; afterwards only `stream_key_prefix` is readable. */
export type RevealedIngestKey = IngestStreamKey & { stream_key: string };

/** Hex SHA-256 of a stream key, as stored in `stream_key_hash`. */
export function hashStreamKey(streamKey: string): string {
  return createHash("sha256").update(streamKey, "utf8").digest("hex");
}

/** What `ingest_stream_keys` stores for a new or rotated key. */
function storedStreamKey(streamKey: string) {
  return { stream_key_hash: hashStreamKey(streamKey), stream_key_prefix: streamKey.slice(0, 8) };
}

/** What `ingest_output_keys` stores for a new or rotated key. */
function storedOutputKey(outputKey: string) {
  const { ciphertext, iv, authTag } = encryptToken(outputKey);
  return { output_key: null, output_key_ciphertext: ciphertext, output_key_iv: iv, output_key_tag: authTag };
}

type StoredOutputKey = Pick<OutputKeyRow, "output_key" | "output_key_ciphertext" | "output_key_iv" | "output_key_tag">;

/** The plaintext of a stored output key. Every write of this code and of the
 *  re-encrypt script clears the plaintext column, so a row that still has one
 *  was written by an older deploy (or not reached by the script yet), and that
 *  value is the current key. */
export function readOutputKeySecret(row: StoredOutputKey): string {
  if (row.output_key) return row.output_key;
  if (row.output_key_ciphertext && row.output_key_iv && row.output_key_tag) {
    return decryptToken(row.output_key_ciphertext, row.output_key_iv, row.output_key_tag);
  }
  throw new Error("Output key row has no key");
}

type NamedOutputKeyRow = Omit<OutputKeyRow, "label"> & { ingest_stream_keys: Pick<StreamKeyRow, "label"> };

function toOutputKey(row: NamedOutputKeyRow): IngestOutputKey {
  const { output_key_ciphertext: _c, output_key_iv: _i, output_key_tag: _t, output_key: _p, ingest_stream_keys, ...rest } = row;
  return { ...rest, label: ingest_stream_keys.label, output_key: readOutputKeySecret(row) };
}

/** Maps a `{ data, error }` result's row(s) to `IngestOutputKey`. */
function mapOutputKeys<R extends { data: NamedOutputKeyRow[] | null; error: unknown }>(result: R) {
  return { ...result, data: result.data ? result.data.map(toOutputKey) : null };
}
function mapOutputKey<R extends { data: NamedOutputKeyRow | null; error: unknown }>(result: R) {
  return { ...result, data: result.data ? toOutputKey(result.data) : null };
}

/** "swl": StreamWizard Live, the phone apps' own. */
export type IngestProtocol = "rtmp" | "srt" | "srtla" | "swl";

export interface StreamKeyOwner {
  user_id: string;
  key_id: string;
  /** Human label of the key ("Camera 1"). */
  label: string;
  /** The key's stored prefix, kept on the session to notice a rotation. */
  key_prefix: string;
  /** The key's SRT passphrase, decrypted; null for none. A secret: never logged. */
  srt_passphrase: string | null;
}

const KEY_OWNER_COLUMNS = "id, user_id, label, stream_key_prefix" as const;

/** The active key with this hash, with its passphrase still encrypted. */
async function selectActiveKeyByHash(client: DBClient, streamKeyHash: string) {
  const withPassphrase = await client
    .from("ingest_stream_keys")
    .select(`${KEY_OWNER_COLUMNS}, ${SRT_PASSPHRASE_COLUMNS}`)
    .eq("stream_key_hash", streamKeyHash)
    .eq("is_active", true)
    .maybeSingle();
  // undefined_column: a database without passphrases yet.
  if (withPassphrase.error?.code !== "42703") return withPassphrase;
  const { data, error } = await client
    .from("ingest_stream_keys")
    .select(KEY_OWNER_COLUMNS)
    .eq("stream_key_hash", streamKeyHash)
    .eq("is_active", true)
    .maybeSingle();
  return { data: data && { ...data, ...NO_SRT_PASSPHRASE }, error };
}

/**
 * Validate a stream key and return its owner. Used by the ingest control plane
 * on every connect. Mirrors getIrlCollectorTokenUserId in ./irl.ts.
 *
 * The key must be active and its owner must hold a plan for `productId` that
 * counts. Null otherwise, the same answer as for an unknown key. past_due counts
 * here, so the caller asks whether the owner may open a stream now. Throws when
 * a query fails or the key's passphrase can't be decrypted, so neither is taken
 * for a bad key or for a key without a passphrase.
 */
export async function getStreamKeyOwner(
  client: DBClient,
  streamKey: string,
  productId: string,
): Promise<StreamKeyOwner | null> {
  const { data, error } = await selectActiveKeyByHash(client, hashStreamKey(streamKey));
  if (error) throw error;
  if (!data) return null;
  if (!(await usersWithPlan(client, [data.user_id], productId)).has(data.user_id)) return null;
  return {
    user_id: data.user_id,
    key_id: data.id,
    label: data.label,
    key_prefix: data.stream_key_prefix,
    srt_passphrase: readSrtPassphrase(data),
  };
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

export async function touchStreamKey(client: DBClient, keyId: string): Promise<void> {
  await client.from("ingest_stream_keys").update({ last_used_at: new Date().toISOString() }).eq("id", keyId);
}

export interface IngestSessionInsert {
  user_id: string;
  key_id: string;
  /** The prefix of the key it was opened with: `StreamKeyOwner.key_prefix`, or `LiveSessionLookup.key_prefix` for "swl". */
  stream_key_prefix: string;
  protocol: IngestProtocol;
  remote_ip?: string | null;
  /**
   * When the node asked for it. rest-api's clock and not the database's, because
   * `endOpenIngestSessionsForLiveSession` and `endOpenIngestSessionsForNode`
   * compare it with the time of a later call.
   */
  started_at: string;
  /** The ingest node that opened it (rest-api takes it from the node's key). */
  node_id: string;
  /** live_sessions.id of a "swl" session, left out for the other protocols. At
   *  most one open row per live session and node (23505 otherwise). */
  live_session_id?: string;
}

/** Open a session row when a stream is authorized; returns the new session id. */
export const insertIngestSession = withMetrics(
  "ingest_sessions",
  "insert",
  async (client: DBClient, data: IngestSessionInsert) =>
    client.from("ingest_sessions").insert(data).select("id").single(),
);

const selectActiveOutputKeySecrets = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, keyId: string) =>
    client
      .from("ingest_output_keys")
      .select("output_key, output_key_ciphertext, output_key_iv, output_key_tag")
      .eq("key_id", keyId)
      .eq("is_active", true),
);

/** OBS output keys an authorized ingest key pushes to (active ones only), decrypted. */
export async function getOutputKeysForKey(
  client: DBClient,
  keyId: string,
): Promise<{ data: { output_key: string }[] | null; error: unknown }> {
  const result = await selectActiveOutputKeySecrets(client, keyId);
  if (result.error || !result.data) return { data: null, error: result.error };
  try {
    return { data: result.data.map((row) => ({ output_key: readOutputKeySecret(row) })), error: null };
  } catch (error) {
    // A key that won't decrypt (its token key isn't configured) fails the
    // session open like a database error would.
    return { data: null, error };
  }
}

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

/** For a session that had ended before its node reported it; the report is stored once. */
const storeBitrateOfEndedSession = withMetrics(
  "ingest_sessions",
  "update",
  async (client: DBClient, sessionId: string, nodeId: string, lastBitrateKbps: number | null) =>
    client
      .from("ingest_sessions")
      .update({ last_bitrate_kbps: lastBitrateKbps })
      .eq("id", sessionId)
      .eq("node_id", nodeId)
      .not("ended_at", "is", null)
      .is("last_bitrate_kbps", null)
      .select("user_id"),
);

const selectSessionOwnerForNode = withMetrics(
  "ingest_sessions",
  "select",
  async (client: DBClient, sessionId: string, nodeId: string) =>
    client.from("ingest_sessions").select("user_id").eq("id", sessionId).eq("node_id", nodeId).maybeSingle(),
);

/**
 * Stores what a node reports when one of its sessions ends. The first report
 * sets ended_at and the last bitrate. The session can have ended before it: a
 * key that is rotated or turned off ends its sessions in the database, and the
 * node reports them after its next check. That keeps its ended_at, gets the
 * bitrate and is a first report too. Later reports change nothing (firstReport:
 * false); only a repeated report without a bitrate counts as the first again.
 * null when no session with this id was opened by this node, the same as a
 * missing one.
 */
export async function endIngestSession(
  client: DBClient,
  sessionId: string,
  nodeId: string,
  lastBitrateKbps: number | null,
): Promise<{ user_id: string; firstReport: boolean } | null> {
  for (const store of [closeOpenSessionForNode, storeBitrateOfEndedSession]) {
    const { data, error } = await store(client, sessionId, nodeId, lastBitrateKbps);
    if (error) throw error;
    if (data?.[0]) return { user_id: data[0].user_id, firstReport: true };
  }

  const existing = await selectSessionOwnerForNode(client, sessionId, nodeId);
  if (existing.error) throw existing.error;
  return existing.data ? { user_id: existing.data.user_id, firstReport: false } : null;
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

/** When the newest stored stats of a session were measured, or null when it has none. */
export async function getLastIngestStatsAt(client: DBClient, sessionId: string): Promise<string | null> {
  const { data, error } = await client
    .from("ingest_session_stats")
    .select("recorded_at")
    .eq("session_id", sessionId)
    .order("recorded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.recorded_at ?? null;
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

export const selectIngestKeyIds = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, userId: string) =>
    client.from("ingest_stream_keys").select("id").eq("user_id", userId).limit(1),
);

export const selectIngestKeys = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, userId: string) =>
    client
      .from("ingest_stream_keys")
      .select(INGEST_STREAM_KEY_COLUMNS)
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
);

/** Stores a new key as its hash. The caller shows `streamKey` once; it can't be read back. */
export const insertIngestKey = withMetrics(
  "ingest_stream_keys",
  "insert",
  async (client: DBClient, values: { user_id: string; label: string; streamKey: string }) =>
    client
      .from("ingest_stream_keys")
      .insert({ user_id: values.user_id, label: values.label, ...storedStreamKey(values.streamKey) })
      .select(INGEST_STREAM_KEY_COLUMNS)
      .single(),
);

/** Replaces a key with `streamKey` (stored as its hash); the old key stops working. */
export const rotateIngestKeySecret = withMetrics(
  "ingest_stream_keys",
  "update",
  async (client: DBClient, id: string, userId: string, streamKey: string) =>
    client
      .from("ingest_stream_keys")
      .update({ stream_key: null, ...storedStreamKey(streamKey) })
      .eq("id", id)
      .eq("user_id", userId)
      .select(INGEST_STREAM_KEY_COLUMNS)
      .single(),
);

export const deleteIngestKey = withMetrics(
  "ingest_stream_keys",
  "delete",
  async (client: DBClient, id: string, userId: string) =>
    client.from("ingest_stream_keys").delete().eq("id", id).eq("user_id", userId),
);

/** Ownership check before an output key is attached to an ingest key. */
export const ingestKeyBelongsToUser = async (client: DBClient, keyId: string, userId: string) => {
  const { data, error } = await client
    .from("ingest_stream_keys")
    .select("id")
    .eq("id", keyId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return !!data;
};

/** Stores a new output key encrypted and returns it decrypted. */
export const insertOutputKey = withMetrics(
  "ingest_output_keys",
  "insert",
  async (client: DBClient, values: { user_id: string; key_id: string; outputKey: string }) =>
    mapOutputKey(
      await client
        .from("ingest_output_keys")
        .insert({ user_id: values.user_id, key_id: values.key_id, ...storedOutputKey(values.outputKey) })
        .select(INGEST_OUTPUT_KEY_COLUMNS)
        .single(),
    ),
);

/** The user's output keys, decrypted. */
export const selectOutputKeys = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, userId: string, keyId?: string) => {
    const query = client.from("ingest_output_keys").select(INGEST_OUTPUT_KEY_COLUMNS).eq("user_id", userId);
    return mapOutputKeys(await (keyId ? query.eq("key_id", keyId) : query).order("created_at", { ascending: false }));
  },
);

export const rotateOutputKeySecret = withMetrics(
  "ingest_output_keys",
  "update",
  async (client: DBClient, id: string, userId: string, outputKey: string) =>
    mapOutputKey(
      await client
        .from("ingest_output_keys")
        .update(storedOutputKey(outputKey))
        .eq("id", id)
        .eq("user_id", userId)
        .select(INGEST_OUTPUT_KEY_COLUMNS)
        .single(),
    ),
);

export const deleteOutputKey = withMetrics(
  "ingest_output_keys",
  "delete",
  async (client: DBClient, id: string, userId: string) =>
    client.from("ingest_output_keys").delete().eq("id", id).eq("user_id", userId),
);
