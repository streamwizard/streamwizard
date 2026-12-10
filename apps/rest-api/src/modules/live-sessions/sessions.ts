import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { encryptToken } from "@repo/supabase/crypto";
import { listActiveIngestKeysForUser } from "@repo/supabase/queries/ingest/ingest";
import {
  createLiveSession as insertLiveSession,
  endLiveSessionForUser,
  renewLiveSessionForUser,
} from "@repo/supabase/queries/ingest/live-sessions";
import { listOpenPluginSessionNodeIds } from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { getUserActiveSubscriptionId } from "@repo/supabase/queries/subscriptions/subscriptions";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { ipAddress } from "@/lib/node-schemas";
import { accountHasLiveAccess, LIVE_ACCESS_PRODUCT } from "@/modules/live-sessions/access";
import { newSessionSecret, newWireId } from "@/modules/live-sessions/credentials";
import { chooseLatencyMaxMs, chooseLatencyMs, sessionLatencyMs } from "@/modules/live-sessions/latency";
import { boundNode, loadLiveNodes, phoneTarget, pickIngestTarget } from "@/modules/live-sessions/regions";
import type { LiveIngestEndpoint } from "@/schemas/env";

// The phone app opens a live session with one of the signed-in user's ingest
// keys, named by id (SWIRL-400: the raw key never leaves the server), and
// gets a wire id, a secret and the ingest addresses back. Without an id the
// account's only active key is used ("no_key" / "key_required" otherwise).
// The key must be active, the user's own, and its owner must hold a Cloud
// OBS plan; every refusal is the same "invalid_key", so a caller can't tell
// an unknown key id from someone else's. A new session revokes the key's
// open ones.
//
// The node (SWIRL-418): when the account's OBS plugin has an open session on
// a live node, the phone gets that node whatever region it asked for, so the
// node can hand the phone feed to the plugin. Else the asked region's node.
// The session stores its node; the node lookup refuses it on another node.
//
// A session lasts LIVE_SESSION_LIFETIME_S (at most 24 h). The phone renews it
// before it runs out; a renewal moves expires_at to now plus the lifetime,
// in place, and the ingest node picks that up at its next lookup.
//
// The session secret and the stream key never reach a log, an error report
// or a URL.

/** Bonded protocol version the sessions are opened for. */
export const LIVE_PROTOCOL_VERSION = 1;

/**
 * Rate limits, per rest-api replica (TtlCache counters, like the ingest
 * node's keyFailures). A real phone opens a session per stream, so these
 * only bite on a loop or someone probing keys.
 *
 * Creates: 10 a minute per user, 5 a minute per stream key, 30 a minute per
 * IP (several phones behind one carrier NAT). Invalid keys: 10 per 10
 * minutes per user, 20 per 10 minutes per IP. Every attempt is counted
 * before the key lookup, so parallel requests can't slip past; a valid key
 * gives its invalid-key attempt back. A 503 (no ingest node) also takes a
 * create slot: the node list is read after the create limit, so a loop
 * can't hammer the database.
 *
 * Renewals: 10 a minute per user. A phone renews well before expiry, so
 * this only bites on a loop.
 */
const CREATE_WINDOW_MS = 60 * 1000;
const CREATES_PER_USER = 10;
const CREATES_PER_KEY = 5;
const CREATES_PER_IP = 30;
const INVALID_KEY_WINDOW_MS = 10 * 60 * 1000;
const INVALID_KEYS_PER_USER = 10;
const INVALID_KEYS_PER_IP = 20;
const RENEW_WINDOW_MS = 60 * 1000;
const RENEWALS_PER_USER = 10;
/** GET /api/live/keys: 30 a minute per user, as /regions. */
const KEY_LIST_WINDOW_MS = 60 * 1000;
const KEY_LISTS_PER_USER = 30;

const creates = new AttemptLimiter({ windowMs: CREATE_WINDOW_MS });
const invalidKeys = new AttemptLimiter({ windowMs: INVALID_KEY_WINDOW_MS });
const renewals = new AttemptLimiter({ windowMs: RENEW_WINDOW_MS });
const keyLists = new AttemptLimiter({ windowMs: KEY_LIST_WINDOW_MS });

/** Tests only. */
export function resetLiveSessionLimits(): void {
  creates.clear();
  invalidKeys.clear();
  renewals.clear();
  keyLists.clear();
}

/** A wire id collision is a 1-in-2^64 event; a few retries are plenty. */
const MAX_WIRE_ID_ATTEMPTS = 3;
const UNIQUE_VIOLATION = "23505";

export interface CreatedLiveSession {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  /** The ingest key the session uses, also when picked from the account. */
  stream_key_id: string;
  ingest: LiveIngestEndpoint[];
  /** The ingest region the session got (regions.ts), null on the LIVE_INGEST_ENDPOINTS fallback. */
  region: string | null;
  expires_at: string;
  /** Whole seconds from now until expires_at, never negative. */
  expires_in: number;
  /** The session's latency budget in ms; the node lookup states the same (latency.ts). */
  latency_ms: number;
  /** The auto-grow delay ceiling in ms (SWIRL-393), only when granted; latency_ms <= it <= 10000. */
  latency_max_ms?: number;
}

/** A session's expiry as the create and renew answers state it. */
export interface LiveSessionExpiry {
  /** ISO 8601, UTC, milliseconds. */
  expires_at: string;
  expires_in: number;
}

/**
 * expires_at as ISO 8601 UTC and the whole seconds until then (rounded
 * down, so a phone never waits past it; 0 once it has passed).
 */
export function sessionExpiry(expiresAt: string, now: number): LiveSessionExpiry {
  const at = new Date(expiresAt);
  return { expires_at: at.toISOString(), expires_in: Math.max(0, Math.floor((at.getTime() - now) / 1000)) };
}

export type CreateLiveSessionResult =
  | { ok: true; session: CreatedLiveSession }
  | { ok: false; reason: "unavailable" | "invalid_key" | "no_key" | "key_required" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

export interface CreateLiveSessionInput {
  userId: string;
  /** One of the user's ingest key ids; absent: the account's only active key. */
  streamKeyId?: string;
  /** The caller's IP (clientIp), for the per-IP limits and the row. */
  ip: string;
  /** The region the phone asked for; absent or unknown gets the default. */
  region?: string;
  /** The latency budget the phone asked for (800..10000 ms); absent gets LIVE_LATENCY_MS. */
  latencyMs?: number;
  /** The auto-grow ceiling the phone asked for (800..10000 ms); absent: auto-grow off. */
  latencyMaxMs?: number;
}

/** POST /api/live/sessions */
export async function createLiveSession({
  userId,
  streamKeyId,
  ip,
  region,
  latencyMs,
  latencyMaxMs,
}: CreateLiveSessionInput): Promise<CreateLiveSessionResult> {
  const userKey = `user:${userId}`;
  const ipKey = `ip:${ip}`;
  const createWait = creates.take([
    { key: userKey, limit: CREATES_PER_USER },
    { key: ipKey, limit: CREATES_PER_IP },
  ]);
  if (createWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: createWait };

  // After the create limit, so a loop can't hammer the node list.
  const nodes = await loadLiveNodes();
  if (!nodes) return { ok: false, reason: "failed" };
  let pluginNodeIds: string[] = [];
  if (nodes.length > 0) {
    try {
      pluginNodeIds = await listOpenPluginSessionNodeIds(supabase, userId);
    } catch {
      // Only a generic message, as for the node list.
      reportError(new Error("list plugin session nodes failed"), "live-sessions.create", { user_id: userId });
      return { ok: false, reason: "failed" };
    }
  }
  const pluginNode = boundNode(nodes, pluginNodeIds);
  const target = pluginNode ? phoneTarget(pluginNode) : pickIngestTarget(nodes, region);
  if (target.ingest.length === 0) return { ok: false, reason: "unavailable" };

  const invalidWait = invalidKeys.take([
    { key: userKey, limit: INVALID_KEYS_PER_USER },
    { key: ipKey, limit: INVALID_KEYS_PER_IP },
  ]);
  if (invalidWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: invalidWait };

  const { data: found, error: keysError } = await listActiveIngestKeysForUser(supabase, userId, streamKeyId);
  if (keysError) {
    // Only the code, as below.
    reportError(new Error(`list ingest keys failed (${keysError.code})`), "live-sessions.create", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  // The plan first: a plan-less account gets "invalid_key" however many keys it has.
  if (!(await getUserActiveSubscriptionId(supabase, userId, LIVE_ACCESS_PRODUCT))) {
    return { ok: false, reason: "invalid_key" };
  }
  // Not a guess at someone's key: the account just has none or several.
  if (streamKeyId === undefined && found.length !== 1) {
    invalidKeys.refund([userKey, ipKey]);
    return { ok: false, reason: found.length === 0 ? "no_key" : "key_required" };
  }
  const key = found[0];
  if (!key) return { ok: false, reason: "invalid_key" };
  invalidKeys.refund([userKey, ipKey]);

  const keyWait = creates.take([{ key: `key:${key.id}`, limit: CREATES_PER_KEY }]);
  if (keyWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: keyWait };

  const latency = chooseLatencyMs(latencyMs);
  const latencyMax = chooseLatencyMaxMs(latencyMaxMs, latency);
  const secret = newSessionSecret();
  const encrypted = encryptToken(secret);
  const createdIp = ipAddress.safeParse(ip).success ? ip : null;

  for (let attempt = 0; attempt < MAX_WIRE_ID_ATTEMPTS; attempt++) {
    const { data, error } = await insertLiveSession(supabase, {
      user_id: userId,
      key_id: key.id,
      // The race guard: the insert checks id, value and is_active again.
      stream_key: key.stream_key,
      wire_id: newWireId(),
      secret_ciphertext: encrypted.ciphertext,
      secret_iv: encrypted.iv,
      secret_tag: encrypted.authTag,
      protocol_version: LIVE_PROTOCOL_VERSION,
      created_ip: createdIp,
      lifetime_s: env.LIVE_SESSION_LIFETIME_S,
      latency_ms: latency,
      latency_max_ms: latencyMax,
      node_id: target.node_id,
    });
    if (error?.code === UNIQUE_VIOLATION) continue;
    if (error) {
      // Only the code: a database error's detail can echo the row's values.
      reportError(new Error(`create_live_session failed (${error.code})`), "live-sessions.create", { user_id: userId });
      return { ok: false, reason: "failed" };
    }
    // The key was rotated or turned off between the check and the insert.
    if (!data) return { ok: false, reason: "invalid_key" };
    return {
      ok: true,
      session: {
        session_id: data.wire_id,
        session_secret: secret,
        protocol_version: LIVE_PROTOCOL_VERSION,
        stream_key_id: key.id,
        ingest: target.ingest,
        region: target.region,
        ...sessionExpiry(data.expires_at, Date.now()),
        latency_ms: sessionLatencyMs(data.latency_ms),
        ...(data.latency_max_ms != null ? { latency_max_ms: data.latency_max_ms } : {}),
      },
    };
  }
  reportError(new Error("create_live_session kept hitting taken wire ids"), "live-sessions.create", { user_id: userId });
  return { ok: false, reason: "failed" };
}

export type ListLiveKeysResult =
  | { ok: true; keys: { id: string; label: string }[] }
  | { ok: false; reason: "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** GET /api/live/keys: the user's active ingest keys, id and label only (never the key value). */
export async function listLiveKeys(userId: string): Promise<ListLiveKeysResult> {
  const wait = keyLists.take([{ key: `user:${userId}`, limit: KEY_LISTS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  const { data, error } = await listActiveIngestKeysForUser(supabase, userId);
  if (error) {
    reportError(new Error(`list ingest keys failed (${error.code})`), "live-sessions.keys", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  return { ok: true, keys: data.map(({ id, label }) => ({ id, label })) };
}

/**
 * POST /api/live/sessions/:session_id/end
 * → true, also when it had already ended or was revoked
 * → false when the user has no session with this id
 */
export async function endLiveSession(userId: string, wireId: string): Promise<boolean> {
  return (await endLiveSessionForUser(supabase, wireId, userId)) !== null;
}

export interface RenewedLiveSession extends LiveSessionExpiry {
  session_id: string;
}

export type RenewLiveSessionResult =
  | { ok: true; session: RenewedLiveSession }
  | { ok: false; reason: "not_found" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/**
 * POST /api/live/sessions/:session_id/renew. Extends one of the user's
 * sessions to now plus LIVE_SESSION_LIFETIME_S. "not_found" for every
 * session that may not be renewed: unknown, someone else's, ended, revoked,
 * expired, key turned off, or the owner without a Cloud OBS plan (the node
 * lookup's rules), so a caller learns nothing from the refusal.
 */
export async function renewLiveSession(userId: string, wireId: string): Promise<RenewLiveSessionResult> {
  const wait = renewals.take([{ key: `user:${userId}`, limit: RENEWALS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  // The plan, as in the node lookup: losing it turns the keys off, but that
  // sweep runs later than the plan ends.
  if (!(await accountHasLiveAccess(userId))) return { ok: false, reason: "not_found" };

  const { data, error } = await renewLiveSessionForUser(supabase, wireId, userId, env.LIVE_SESSION_LIFETIME_S);
  if (error) {
    // Only the code, as in create.
    reportError(new Error(`renew_live_session failed (${error.code})`), "live-sessions.renew", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  if (!data) return { ok: false, reason: "not_found" };
  return { ok: true, session: { session_id: data.wire_id, ...sessionExpiry(data.expires_at, Date.now()) } };
}
