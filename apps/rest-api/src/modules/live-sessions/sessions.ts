import { supabase } from "@repo/supabase";
import { encryptToken } from "@repo/supabase/crypto";
import { type ActiveIngestKey, listActiveIngestKeysForUser } from "@repo/supabase/queries/ingest/account-keys";
import {
  createLiveSession as insertLiveSession,
  endLiveSessionForUser,
  renewLiveSessionForUser,
} from "@repo/supabase/queries/ingest/live-sessions";
import { listOpenPluginSessionNodeIds } from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { ipAddress } from "@/lib/node-schemas";
import { reportThrottled } from "@/lib/report-throttled";
import { accountMayOpenSession } from "@/modules/live-sessions/access";
import { newSessionSecret, newWireId } from "@/modules/live-sessions/credentials";
import { LIVE_PROTOCOL_VERSION, type LiveSessionExpiry, sessionExpiry } from "@/modules/live-sessions/expiry";
import { chooseLatencyMaxMs, chooseLatencyMs, sessionLatencyMs } from "@/modules/live-sessions/latency";
import {
  boundNode,
  type IngestTarget,
  loadLiveNodes,
  phoneTarget,
  pickIngestTarget,
} from "@/modules/live-sessions/regions";
import type { LiveIngestEndpoint } from "@/schemas/env";

// The sessions of the StreamWizard Live phone app. The phone names one of the
// account's stream keys by id, never by its value, and gets a session id, a
// secret and the address to stream to. A new session replaces the key's open
// one, unless the app asks by itself (recovering) and another stream has that one:
// two phones on one key would otherwise take the stream from each other for ever.
//
// A session lasts LIVE_SESSION_LIFETIME_S. The phone renews it in time, which
// moves expires_at to now plus the lifetime. The ingest node sees that the next
// time it looks the session up.
//
// The secret goes to the phone once and is stored encrypted. It never gets into
// a log, a report or a URL.

const MINUTE_MS = 60 * 1000;

/** New sessions a minute. A phone opens one per stream, and phones on one mobile network can share an address. */
const CREATES_PER_USER = 10;
const CREATES_PER_KEY = 5;
const CREATES_PER_IP = 30;
const creates = new AttemptLimiter({ windowMs: MINUTE_MS });

/**
 * Keys that aren't the account's own, in 10 minutes. An account without access
 * counts for itself only, not for the address it shares with other streamers.
 */
const INVALID_KEYS_PER_USER = 10;
const INVALID_KEYS_PER_IP = 20;
const invalidKeys = new AttemptLimiter({ windowMs: 10 * MINUTE_MS });

const RENEWALS_PER_USER = 10;
const renewals = new AttemptLimiter({ windowMs: MINUTE_MS });

const ENDS_PER_USER = 30;
const ends = new AttemptLimiter({ windowMs: MINUTE_MS });

const KEY_LISTS_PER_USER = 30;
const keyLists = new AttemptLimiter({ windowMs: MINUTE_MS });

/** Tests only. */
export function resetLiveSessionLimits(): void {
  for (const limiter of [creates, invalidKeys, renewals, ends, keyLists]) limiter.clear();
}

type RateLimited = { ok: false; reason: "rate_limited"; retryAfterSeconds: number };
const rateLimited = (retryAfterSeconds: number): RateLimited => ({
  ok: false,
  reason: "rate_limited",
  retryAfterSeconds,
});

export interface LiveSessionRequest {
  userId: string;
  /** One of the account's stream keys. Absent: its only active one. */
  streamKeyId?: string;
  /** The phone's address, for the limits and the stored session. */
  ip: string;
  region?: string;
  latencyMs?: number;
  latencyMaxMs?: number;
  /** The phone's id for the stream. */
  streamId?: string;
  /** The app asks by itself. Needs streamId. */
  recovering?: boolean;
}

/** What the phone gets for a new session. The app reads these names. */
interface CreatedLiveSession extends LiveSessionExpiry {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  /** The key the session is for, also when the phone named none. */
  stream_key_id: string;
  ingest: LiveIngestEndpoint[];
  /** null on LIVE_INGEST_ENDPOINTS. */
  region: string | null;
  latency_ms: number;
  /** Only when the delay may grow by itself. */
  latency_max_ms?: number;
}

export type CreateLiveSessionResult =
  | { ok: true; session: CreatedLiveSession }
  | { ok: false; reason: "unavailable" | "invalid_key" | "no_key" | "key_required" | "live_elsewhere" | "failed" }
  | RateLimited;

/**
 * Where a new session streams to: the node that the account's OBS plugin is
 * connected to, so the two meet there, or else one in the region asked for.
 * null when the nodes can't be read (reported).
 */
async function chooseTarget(userId: string, region: string | undefined): Promise<IngestTarget | null> {
  const nodes = await loadLiveNodes();
  if (!nodes) return null;
  if (nodes.length === 0) return phoneTarget(null);
  const pluginNode = boundNode(nodes, await listOpenPluginSessionNodeIds(supabase, userId));
  return pluginNode ? phoneTarget(pluginNode) : pickIngestTarget(nodes, region);
}

type KeyChoice = ActiveIngestKey | "no_access" | "invalid_key" | "no_key" | "key_required";

/**
 * The key a new session is for. "invalid_key" says as little as possible: the
 * same for a key that doesn't exist, is off or is someone else's. An account
 * without access gets that answer too, whatever keys it has.
 */
async function findKey(userId: string, streamKeyId: string | undefined): Promise<KeyChoice> {
  const [keys, mayOpen] = await Promise.all([
    listActiveIngestKeysForUser(supabase, userId, streamKeyId),
    accountMayOpenSession(userId),
  ]);
  if (!mayOpen) return "no_access";
  if (streamKeyId === undefined && keys.length > 1) return "key_required";
  return keys[0] ?? (streamKeyId === undefined ? "no_key" : "invalid_key");
}

/** A taken session id is a 1 in 2^64 chance. */
const MAX_WIRE_ID_ATTEMPTS = 3;

async function openSession(
  { userId, ip, latencyMs, latencyMaxMs, streamId, recovering = false }: LiveSessionRequest,
  key: ActiveIngestKey,
  target: IngestTarget,
): Promise<CreateLiveSessionResult> {
  const latency = chooseLatencyMs(latencyMs);
  const secret = newSessionSecret();
  const encrypted = encryptToken(secret);
  for (let attempt = 0; attempt < MAX_WIRE_ID_ATTEMPTS; attempt++) {
    const session = await insertLiveSession(supabase, {
      user_id: userId,
      key_id: key.id,
      stream_key_hash: key.stream_key_hash,
      wire_id: newWireId(),
      secret_ciphertext: encrypted.ciphertext,
      secret_iv: encrypted.iv,
      secret_tag: encrypted.authTag,
      protocol_version: LIVE_PROTOCOL_VERSION,
      created_ip: ipAddress.safeParse(ip).data ?? null,
      lifetime_s: env.LIVE_SESSION_LIFETIME_S,
      latency_ms: latency,
      latency_max_ms: chooseLatencyMaxMs(latencyMaxMs, latency),
      node_id: target.node_id,
      stream_id: streamId ?? null,
      recovering,
    });
    if (session === "wire_id_taken") continue;
    if (session === "live_elsewhere") return { ok: false, reason: "live_elsewhere" };
    // The key was changed or turned off after findKey() read it.
    if (!session) return { ok: false, reason: "invalid_key" };
    return {
      ok: true,
      session: {
        session_id: session.wire_id,
        session_secret: secret,
        protocol_version: LIVE_PROTOCOL_VERSION,
        stream_key_id: key.id,
        ingest: target.ingest,
        region: target.region,
        ...sessionExpiry(session.expires_at, env.LIVE_SESSION_LIFETIME_S),
        latency_ms: sessionLatencyMs(session.latency_ms),
        ...(session.latency_max_ms === null ? {} : { latency_max_ms: session.latency_max_ms }),
      },
    };
  }
  throw new Error(`no free session id in ${MAX_WIRE_ID_ATTEMPTS} tries`);
}

/** POST /api/live/sessions */
export async function createLiveSession(request: LiveSessionRequest): Promise<CreateLiveSessionResult> {
  const { userId, streamKeyId, ip, region } = request;
  const user = `user:${userId}`;
  const address = `ip:${ip}`;
  const createWait = creates.take([
    { key: user, limit: CREATES_PER_USER },
    { key: address, limit: CREATES_PER_IP },
  ]);
  if (createWait !== null) return rateLimited(createWait);

  try {
    const target = await chooseTarget(userId, region);
    if (!target) return { ok: false, reason: "failed" };
    if (target.ingest.length === 0) return { ok: false, reason: "unavailable" };

    // The user's count goes up before the key is read, so tries at the same time
    // all count, and is given back unless the key turns out not to be theirs. The
    // address's only goes up then: other streamers' phones can be asking from it.
    const perUser = { key: user, limit: INVALID_KEYS_PER_USER };
    const perAddress = { key: address, limit: INVALID_KEYS_PER_IP };
    const invalidWait = invalidKeys.wait([perUser, perAddress]);
    if (invalidWait !== null) return rateLimited(invalidWait);
    invalidKeys.take([perUser]);
    let key: KeyChoice | undefined;
    try {
      key = await findKey(userId, streamKeyId);
    } finally {
      if (key !== "invalid_key" && key !== "no_access") invalidKeys.refund([user]);
    }
    if (key === "invalid_key") invalidKeys.take([perAddress]);
    if (key === "no_access") return { ok: false, reason: "invalid_key" };
    if (typeof key === "string") return { ok: false, reason: key };

    const keyWait = creates.take([{ key: `key:${key.id}`, limit: CREATES_PER_KEY }]);
    if (keyWait !== null) return rateLimited(keyWait);
    return await openSession(request, key, target);
  } catch (err) {
    reportThrottled(err, "live-sessions.create", { userId });
    return { ok: false, reason: "failed" };
  }
}

export type ListLiveKeysResult =
  | { ok: true; keys: { id: string; label: string }[] }
  | { ok: false; reason: "failed" }
  | RateLimited;

/** GET /api/live/keys: the active stream keys the streamer can pick from, by name. */
export async function listLiveKeys(userId: string): Promise<ListLiveKeysResult> {
  const wait = keyLists.take([{ key: `user:${userId}`, limit: KEY_LISTS_PER_USER }]);
  if (wait !== null) return rateLimited(wait);
  try {
    const keys = await listActiveIngestKeysForUser(supabase, userId);
    return { ok: true, keys: keys.map(({ id, label }) => ({ id, label })) };
  } catch (err) {
    reportThrottled(err, "live-sessions.list-keys", { userId });
    return { ok: false, reason: "failed" };
  }
}

export type RenewLiveSessionResult =
  | { ok: true; session: LiveSessionExpiry & { session_id: string } }
  | { ok: false; reason: "not_found" | "failed" }
  | RateLimited;

/**
 * POST /api/live/sessions/:session_id/renew
 *
 * "not_found" for every session that can't be renewed: unknown, someone else's,
 * ended, replaced, expired, its key off, or its account may not open one now. The
 * phone then opens a new one. After "failed" it asks again.
 */
export async function renewLiveSession(userId: string, wireId: string): Promise<RenewLiveSessionResult> {
  const wait = renewals.take([{ key: `user:${userId}`, limit: RENEWALS_PER_USER }]);
  if (wait !== null) return rateLimited(wait);
  try {
    if (!(await accountMayOpenSession(userId))) return { ok: false, reason: "not_found" };
    const renewed = await renewLiveSessionForUser(supabase, wireId, userId, env.LIVE_SESSION_LIFETIME_S);
    if (!renewed) return { ok: false, reason: "not_found" };
    return { ok: true, session: { session_id: renewed.wire_id, ...sessionExpiry(renewed.expires_at, env.LIVE_SESSION_LIFETIME_S) } };
  } catch (err) {
    reportThrottled(err, "live-sessions.renew", { userId });
    return { ok: false, reason: "failed" };
  }
}

export type EndLiveSessionResult = { ok: true } | { ok: false; reason: "not_found" | "failed" } | RateLimited;

/** POST /api/live/sessions/:session_id/end. Also ok for a session of the user's that had ended already. */
export async function endLiveSession(userId: string, wireId: string): Promise<EndLiveSessionResult> {
  const wait = ends.take([{ key: `user:${userId}`, limit: ENDS_PER_USER }]);
  if (wait !== null) return rateLimited(wait);
  try {
    return (await endLiveSessionForUser(supabase, wireId, userId)) ? { ok: true } : { ok: false, reason: "not_found" };
  } catch (err) {
    reportThrottled(err, "live-sessions.end", { userId });
    return { ok: false, reason: "failed" };
  }
}
