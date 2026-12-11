import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { encryptToken } from "@repo/supabase/crypto";
import { listOpenLiveSessionNodeIds } from "@repo/supabase/queries/ingest/live-sessions";
import {
  createPluginSession as insertPluginSession,
  endPluginSessionForInstance,
  getPluginInstanceByTokenHash,
  getPluginSessionByWireId,
  listActivePluginTokenHashes,
  renewPluginSessionForInstance,
} from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { getUserNames } from "@repo/supabase/queries/users/user";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { ipAddress } from "@/lib/node-schemas";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import { newSessionSecret, newWireId } from "@/modules/live-sessions/credentials";
import { boundNode, loadLiveNodes, pickIngestNode } from "@/modules/live-sessions/regions";
import { LIVE_PROTOCOL_VERSION, sessionExpiry, type LiveSessionExpiry } from "@/modules/live-sessions/sessions";
import { pluginSessionLatencyMs } from "@/modules/obs-plugin/latency";
import { hashPluginToken, readPluginToken } from "@/modules/obs-plugin/token";
import type { LiveIngestEndpoint } from "@/schemas/env";

// The OBS plugin exchanges its plugin token for a plugin session (SWIRL-146,
// SWIRL-219): a wire id, a 32-byte secret, the ingest addresses and the
// latency budget, the plugin-side twin of a phone session
// (live-sessions/sessions.ts). One session per OBS process run: every create
// gives a new session and revokes the instance's open ones. The secret is
// returned by create only, once; no call gives an existing session's secret
// to a token holder.
//
// The node (SWIRL-418): the plugin gets the plugin address of the node the
// account's open phone session is on, so phone feed and plugin meet on one
// node; else a live node with a plugin address in the default region; with
// no such node, LIVE_PLUGIN_INGEST_ENDPOINTS (dev rigs). The session stores
// its node; the node lookup refuses it on another node.
//
// A session lasts LIVE_PLUGIN_SESSION_LIFETIME_S (at most 24 h). The plugin
// renews it before it runs out; a renewal moves expires_at in place and the
// ingest node picks that up at its next lookup.
//
// The token is looked up by its SHA-256 on every call, also when it is in
// the cache of known tokens (below): a revoked instance is refused at its
// next call. A token that
// is unknown, malformed or revoked gets one answer ("invalid_token", 401):
// the plugin then deletes it and stops asking.
//
// The plugin token, the session secret and the Authorization header never
// reach a log, an error report or a URL.

/**
 * Limits, per rest-api replica (in-memory, like the phone's).
 *
 * Per instance: 6 creates, 10 renewals and 10 ends a minute (feeds.ts: 30
 * lists). Per IP: 120 creates, and 120 renews and ends together, apart from
 * the creates' count. A real plugin opens a session per OBS start and renews
 * about once a day, so these only bite on a loop.
 *
 * The per-IP limits count misses only (SWIRL-455): a cloud node's OBS
 * instances share one IP, so one tenant looping on made-up tokens must not
 * lock out the others. A token in `knownTokenHashes` skips the IP limit and
 * takes its instance's limit before the database read; any other well-formed
 * token takes the IP limit before the read (these routes are not behind the
 * 401 IP lockout, so this bounds the reads made-up tokens cause), and gets
 * the attempt back when it turns out valid. Malformed and dead-cached tokens
 * cost no read and no IP attempt. When a token is unknown and its IP is
 * full, the live tokens are reloaded in bulk (`bulkTokens`, at most once
 * per 10 s, 2 s timeout) and the token checked again, so a new instance or one unseen since a restart
 * is not locked out by a neighbour's misses: it waits at most ~10 s.
 */
const WINDOW_MS = 60 * 1000;
const CREATES_PER_IP = 120;
const CREATES_PER_INSTANCE = 6;
const RENEWALS_PER_INSTANCE = 10;
const RENEWS_AND_ENDS_PER_IP = 120;
const ENDS_PER_INSTANCE = 10;

const creates = new AttemptLimiter({ windowMs: WINDOW_MS });
const renewals = new AttemptLimiter({ windowMs: WINDOW_MS });
const renewsAndEnds = new AttemptLimiter({ windowMs: WINDOW_MS });

/**
 * Token hashes that were just found unknown or revoked, for 5 seconds, so a
 * plugin looping on a dead token costs one read per 5 seconds instead of
 * one per request. Dead tokens only: a valid token is never cached, and a
 * dead one can't come back (a token is random and made together with its
 * row; revoked is for good).
 */
const DEAD_TOKEN_TTL_MS = 5 * 1000;
const deadTokenHashes = new TtlCache<true>({ ttlMs: DEAD_TOKEN_TTL_MS, maxEntries: 10_000 });

/**
 * Token hashes last found valid, to their instance id, for 48 h after the
 * last success: longer than a session's lifetime, so a renewal
 * still finds its token. Only decides which limit a call takes: the token is
 * still read on every call, so revoking takes effect at once.
 */
const KNOWN_TOKEN_TTL_MS = 48 * 60 * 60 * 1000;
const knownTokenHashes = new TtlCache<string>({ ttlMs: KNOWN_TOKEN_TTL_MS, maxEntries: 10_000 });

/**
 * Every live instance's token hash to its id, from the last bulk reload,
 * replaced whole on each reload (apart from knownTokenHashes, so a big
 * reload can't push the hot tokens out). Checked only when an IP is full.
 * At most once per 10 s, one at a time; a reload that takes over 2 s is
 * aborted and its callers get 429.
 */
const BULK_REFRESH_MS = 10 * 1000;
const BULK_REFRESH_TIMEOUT_MS = 2 * 1000;
let bulkTokens = new Map<string, string>();
let lastBulkRefreshAt = -Infinity;
let bulkRefresh: Promise<void> | null = null;
let bulkGeneration = 0;

/** Starts or joins the bulk reload. Settles within the timeout; a failed or late read is reported and changes nothing. */
function refreshBulkTokens(): Promise<void> {
  if (bulkRefresh) return bulkRefresh;
  if (Date.now() - lastBulkRefreshAt < BULK_REFRESH_MS) return Promise.resolve();
  lastBulkRefreshAt = Date.now();
  const generation = ++bulkGeneration;
  const refresh = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      reportError(new Error("list plugin token hashes timed out"), "plugin-sessions.known-tokens");
      resolve();
    }, BULK_REFRESH_TIMEOUT_MS);
    listActivePluginTokenHashes(supabase, AbortSignal.timeout(BULK_REFRESH_TIMEOUT_MS))
      .then((rows) => {
        // A late answer from an older reload must not replace a newer one.
        if (generation === bulkGeneration) bulkTokens = new Map(rows.map((r) => [r.token_hash, r.id]));
      })
      .catch(() => {
        // Only a generic message: the error could echo rows.
        reportError(new Error("list plugin token hashes failed"), "plugin-sessions.known-tokens");
      })
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  }).finally(() => {
    if (bulkRefresh === refresh) bulkRefresh = null;
  });
  bulkRefresh = refresh;
  return refresh;
}

/**
 * More than 10 new sessions in an hour for one instance is reported, once
 * per hour window: a real OBS makes one per start, so this is a crash loop
 * or two holders of one token pushing each other out (a stolen token).
 * Nothing is refused here; the per-minute limit does that.
 */
const NEW_SESSIONS_PER_HOUR_ALARM = 10;
const HOUR_MS = 60 * 60 * 1000;
const hourlyCreates = new AttemptLimiter({ windowMs: HOUR_MS });
const reportedHours = new TtlCache<number>({ ttlMs: HOUR_MS });

/** Tests only. */
export function resetPluginSessionLimits(): void {
  creates.clear();
  renewals.clear();
  renewsAndEnds.clear();
  deadTokenHashes.clear();
  knownTokenHashes.clear();
  bulkTokens = new Map();
  lastBulkRefreshAt = -Infinity;
  bulkRefresh = null;
  hourlyCreates.clear();
  reportedHours.clear();
}

/** A wire id collision is a 1-in-2^64 event; a few retries are plenty. */
const MAX_WIRE_ID_ATTEMPTS = 3;
const UNIQUE_VIOLATION = "23505";

/** The plugin instance a valid token belongs to. */
export interface PluginInstance {
  id: string;
  userId: string;
  name: string;
  /** The token's hash, for the insert's "still this token" check. Never the token. */
  tokenHash: string;
}

/**
 * The instance behind an Authorization header, or null for every token that
 * is not a live one: no header, another scheme, malformed, unknown, revoked.
 * Throws when the database can't be read: that must be a 500, never a 401,
 * because a 401 makes the plugin delete its token.
 */
export async function authenticatePlugin(authorization: string | undefined): Promise<PluginInstance | null> {
  const token = readPluginToken(authorization);
  if (token === null) return null;
  const tokenHash = hashPluginToken(token);
  if (deadTokenHashes.get(tokenHash)) return null;

  const row = await getPluginInstanceByTokenHash(supabase, tokenHash);
  if (!row || row.revoked_at) {
    deadTokenHashes.set(tokenHash, true);
    return null;
  }
  return { id: row.id, userId: row.user_id, name: row.name, tokenHash };
}

export interface PluginBudget {
  limiter: AttemptLimiter;
  limit: number;
}

export type AuthorizePluginResult =
  | { ok: true; instance: PluginInstance }
  | { ok: false; reason: "invalid_token" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/**
 * authenticatePlugin with the route's limits, per the limits note above:
 * known tokens pay `perInstance` before the read, other tokens pay `perIp`
 * before it and `perInstance` after it, with the IP attempt refunded.
 */
export async function authorizePlugin(
  { authorization, ip }: PluginRequest,
  perIp: PluginBudget,
  perInstance: PluginBudget,
): Promise<AuthorizePluginResult> {
  const token = readPluginToken(authorization);
  if (token === null) return { ok: false, reason: "invalid_token" };
  const tokenHash = hashPluginToken(token);
  if (deadTokenHashes.get(tokenHash)) return { ok: false, reason: "invalid_token" };

  const takeInstance = (id: string) => perInstance.limiter.take([{ key: `instance:${id}`, limit: perInstance.limit }]);
  let knownId = knownTokenHashes.get(tokenHash);
  const ipKey = `ip:${ip}`;
  let ipTaken = false;
  if (!knownId) {
    const ipWait = perIp.limiter.take([{ key: ipKey, limit: perIp.limit }]);
    if (ipWait === null) ipTaken = true;
    else {
      // The IP is full of misses: a valid token may just be new to this replica.
      knownId = bulkTokens.get(tokenHash);
      if (!knownId) {
        await refreshBulkTokens();
        knownId = bulkTokens.get(tokenHash);
      }
      if (!knownId) return { ok: false, reason: "rate_limited", retryAfterSeconds: ipWait };
    }
  }
  if (knownId) {
    const wait = takeInstance(knownId);
    if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  }

  const instance = await authenticatePlugin(authorization);
  if (!instance) {
    knownTokenHashes.delete(tokenHash);
    bulkTokens.delete(tokenHash);
    return { ok: false, reason: "invalid_token" };
  }
  knownTokenHashes.set(tokenHash, instance.id);
  if (ipTaken) {
    perIp.limiter.refund([ipKey]);
    const wait = takeInstance(instance.id);
    if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  }
  return { ok: true, instance };
}

function noteNewSession(instanceId: string): void {
  const key = `instance:${instanceId}`;
  if (hourlyCreates.take([{ key, limit: NEW_SESSIONS_PER_HOUR_ALARM }]) === null) return;
  const windowEnd = hourlyCreates.windowEndsAt(key);
  if (windowEnd === null || reportedHours.get(key) === windowEnd) return;
  reportedHours.set(key, windowEnd, { expiresAt: windowEnd });
  // The instance id only: never the token, a session id or a secret.
  reportError(new Error("plugin instance opened more than 10 sessions in an hour"), "plugin-sessions.many-sessions", {
    instance_id: instanceId,
  });
}

export interface CreatedPluginSession extends LiveSessionExpiry {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  ingest: LiveIngestEndpoint[];
  /** The session's latency budget in ms; the node lookup states the same (latency.ts). */
  latency_ms: number;
  /** The OBS instance the token belongs to, for the plugin's "logged in as" line. */
  instance: { id: string; name: string };
  /** `display_name` is always a string, empty when the account has no name. */
  account: { display_name: string };
}

export type CreatePluginSessionResult =
  | { ok: true; session: CreatedPluginSession }
  | { ok: false; reason: "invalid_token" | "no_access" | "unavailable" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

export interface PluginRequest {
  /** The Authorization header as sent. */
  authorization: string | undefined;
  /** The caller's IP (clientIp), for the per-IP limits and, on create, the row. */
  ip: string;
}

export interface CreatePluginRequest extends PluginRequest {
  /** The plugin build "x.y.z" from its User-Agent, or null. */
  clientBuild: string | null;
}

/**
 * Where a new plugin session dials (see the top of this file), or null when
 * the database fails (reported). `nodeId` null on the env fallback.
 */
async function pickPluginTarget(userId: string): Promise<{ ingest: LiveIngestEndpoint[]; nodeId: string | null } | null> {
  const nodes = (await loadLiveNodes())?.filter((n) => n.plugin);
  if (!nodes) return null;
  let phoneNodeIds: string[] = [];
  if (nodes.length > 0) {
    try {
      phoneNodeIds = await listOpenLiveSessionNodeIds(supabase, userId);
    } catch {
      // Only a generic message, as for the node list.
      reportError(new Error("list live session nodes failed"), "plugin-sessions.create", { user_id: userId });
      return null;
    }
  }
  const node = boundNode(nodes, phoneNodeIds) ?? pickIngestNode(nodes, undefined);
  if (!node?.plugin) return { ingest: env.LIVE_PLUGIN_INGEST_ENDPOINTS, nodeId: null };
  return { ingest: [node.plugin], nodeId: node.id };
}

/** POST /api/obs-plugin/sessions */
export async function createPluginSession({ authorization, ip, clientBuild }: CreatePluginRequest): Promise<CreatePluginSessionResult> {
  const auth = await authorizePlugin(
    { authorization, ip },
    { limiter: creates, limit: CREATES_PER_IP },
    { limiter: creates, limit: CREATES_PER_INSTANCE },
  );
  if (!auth.ok) return auth;
  const { instance } = auth;

  if (!(await accountHasLiveAccess(instance.userId))) return { ok: false, reason: "no_access" };

  // After the instance limit and the access check, so a loop can't hammer the node list.
  const target = await pickPluginTarget(instance.userId);
  if (!target) return { ok: false, reason: "failed" };
  const { ingest, nodeId } = target;
  if (ingest.length === 0) return { ok: false, reason: "unavailable" };
  // Read before the insert: once the session exists its answer must go out.
  const displayName = (await getUserNames(supabase, [instance.userId])).get(instance.userId) ?? "";

  const secret = newSessionSecret();
  const encrypted = encryptToken(secret);
  const createdIp = ipAddress.safeParse(ip).success ? ip : null;

  for (let attempt = 0; attempt < MAX_WIRE_ID_ATTEMPTS; attempt++) {
    const { data, error } = await insertPluginSession(supabase, {
      instance_id: instance.id,
      token_hash: instance.tokenHash,
      wire_id: newWireId(),
      secret_ciphertext: encrypted.ciphertext,
      secret_iv: encrypted.iv,
      secret_tag: encrypted.authTag,
      protocol_version: LIVE_PROTOCOL_VERSION,
      created_ip: createdIp,
      lifetime_s: env.LIVE_PLUGIN_SESSION_LIFETIME_S,
      node_id: nodeId,
      client_build: clientBuild,
    });
    if (error?.code === UNIQUE_VIOLATION) continue;
    if (error) {
      // Only the code: a database error's detail can echo the row's values.
      reportError(new Error(`create_plugin_session failed (${error.code})`), "plugin-sessions.create", {
        instance_id: instance.id,
      });
      return { ok: false, reason: "failed" };
    }
    // The instance was revoked or got another token between the check and the insert.
    if (!data) return { ok: false, reason: "invalid_token" };
    noteNewSession(instance.id);
    return {
      ok: true,
      session: {
        session_id: data.wire_id,
        session_secret: secret,
        protocol_version: LIVE_PROTOCOL_VERSION,
        ingest,
        ...sessionExpiry(data.expires_at, Date.now()),
        latency_ms: pluginSessionLatencyMs(),
        instance: { id: instance.id, name: instance.name },
        account: { display_name: displayName },
      },
    };
  }
  reportError(new Error("create_plugin_session kept hitting taken wire ids"), "plugin-sessions.create", {
    instance_id: instance.id,
  });
  return { ok: false, reason: "failed" };
}

export interface RenewedPluginSession extends LiveSessionExpiry {
  session_id: string;
}

export type RenewPluginSessionResult =
  | { ok: true; session: RenewedPluginSession }
  | { ok: false; reason: "invalid_token" | "not_found" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/**
 * POST /api/obs-plugin/sessions/:session_id/renew. Extends one of the
 * instance's sessions to now plus LIVE_PLUGIN_SESSION_LIFETIME_S, in place
 * (same id and secret). "not_found" for every session that may not be
 * renewed: unknown, malformed id (`wireId` null), another instance's, ended,
 * revoked, expired, or the account without access (the node lookup's
 * rules), so a caller learns nothing from the refusal.
 */
export async function renewPluginSession({
  authorization,
  ip,
  wireId,
}: PluginRequest & { wireId: string | null }): Promise<RenewPluginSessionResult> {
  const auth = await authorizePlugin(
    { authorization, ip },
    { limiter: renewsAndEnds, limit: RENEWS_AND_ENDS_PER_IP },
    { limiter: renewals, limit: RENEWALS_PER_INSTANCE },
  );
  if (!auth.ok) return auth;
  const { instance } = auth;
  if (!wireId) return { ok: false, reason: "not_found" };

  if (!(await accountHasLiveAccess(instance.userId))) return { ok: false, reason: "not_found" };
  if (await shouldMoveNode(wireId, instance.id)) return { ok: false, reason: "not_found" };

  const { data, error } = await renewPluginSessionForInstance(
    supabase,
    wireId,
    instance.id,
    env.LIVE_PLUGIN_SESSION_LIFETIME_S,
  );
  if (error) {
    // Only the code, as in create.
    reportError(new Error(`renew_plugin_session failed (${error.code})`), "plugin-sessions.renew", {
      instance_id: instance.id,
    });
    return { ok: false, reason: "failed" };
  }
  if (!data) return { ok: false, reason: "not_found" };
  return { ok: true, session: { session_id: data.wire_id, ...sessionExpiry(data.expires_at, Date.now()) } };
}

/**
 * True when the instance's session should move to another node: its node no
 * longer takes plugins, the account's newest open phone session is on
 * another plugin node (repairs a phone and a plugin created at the same
 * moment), or it is unbound while a node outside maintenance takes plugins.
 * The renewal is then refused so the plugin makes a new session at expiry,
 * which follows the phone (SWIRL-418); the row is left as it is. A failed
 * read keeps renewing.
 */
async function shouldMoveNode(wireId: string, instanceId: string): Promise<boolean> {
  try {
    const nodes = await loadLiveNodes();
    if (!nodes) return false;
    const row = await getPluginSessionByWireId(supabase, wireId);
    if (!row || row.instance_id !== instanceId) return false;
    const pluginNodes = nodes.filter((n) => n.plugin);
    if (!row.node_id) return pluginNodes.some((n) => !n.maintenance);
    if (!pluginNodes.some((n) => n.id === row.node_id)) return true;
    const phoneNode = boundNode(pluginNodes, await listOpenLiveSessionNodeIds(supabase, row.user_id));
    return phoneNode !== null && phoneNode.id !== row.node_id;
  } catch {
    return false;
  }
}

export type EndPluginSessionResult =
  | { ok: true }
  | { ok: false; reason: "invalid_token" | "not_found" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/**
 * POST /api/obs-plugin/sessions/:session_id/end. Ends one of the instance's
 * sessions; ok also when it had already ended or was revoked. "not_found"
 * when the instance has no session with this id, the same as for another
 * instance's.
 */
export async function endPluginSession({
  authorization,
  ip,
  wireId,
}: PluginRequest & { wireId: string | null }): Promise<EndPluginSessionResult> {
  // The instance key in renewsAndEnds is used by ends only; renewals have their own limiter.
  const auth = await authorizePlugin(
    { authorization, ip },
    { limiter: renewsAndEnds, limit: RENEWS_AND_ENDS_PER_IP },
    { limiter: renewsAndEnds, limit: ENDS_PER_INSTANCE },
  );
  if (!auth.ok) return auth;
  const { instance } = auth;
  if (!wireId) return { ok: false, reason: "not_found" };
  if ((await endPluginSessionForInstance(supabase, wireId, instance.id)) === null) return { ok: false, reason: "not_found" };
  return { ok: true };
}
