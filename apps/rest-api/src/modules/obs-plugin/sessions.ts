import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { encryptToken } from "@repo/supabase/crypto";
import { listOpenLiveSessionNodeIds } from "@repo/supabase/queries/ingest/live-sessions";
import {
  createPluginSession as insertPluginSession,
  endPluginSessionForInstance,
  getPluginSessionByWireId,
  type PluginSessionInsert,
  renewPluginSessionForInstance,
} from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { getUserNames } from "@repo/supabase/queries/users/user";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { ipAddress } from "@/lib/node-schemas";
import { reportThrottled } from "@/lib/report-throttled";
import { accountMayKeepSessions, accountMayOpenSession } from "@/modules/live-sessions/access";
import { newSessionSecret, newWireId } from "@/modules/live-sessions/credentials";
import { LIVE_PROTOCOL_VERSION, type LiveSessionExpiry, sessionExpiry } from "@/modules/live-sessions/expiry";
import { loadLiveNodes } from "@/modules/live-sessions/regions";
import {
  authorizePlugin,
  type PluginInstance,
  type PluginRefusal,
  type PluginRequest,
} from "@/modules/obs-plugin/authorize";
import { pluginDisplayName } from "@/modules/obs-plugin/display-name";
import { pluginSessionLatencyMs } from "@/modules/obs-plugin/latency";
import { belongsOnOtherNode, pickPluginTarget } from "@/modules/obs-plugin/node";
import type { LiveIngestEndpoint } from "@/schemas/env";

// The sessions of the OBS plugin: what lets it pick up the account's streams at
// an ingest node. The plugin trades its token for one each time OBS starts, and
// renews it before it runs out.
//
// Only opening a session gives out its secret, once. Opening one revokes the
// instance's other open sessions.

/** Two sessions with the same random 64-bit id is next to impossible, so a few tries are plenty. */
const MAX_WIRE_ID_ATTEMPTS = 3;

/**
 * More new sessions than this in an hour for one instance is reported, once per
 * hour: OBS keeps restarting, or two computers use one token and keep taking
 * over from each other. Nothing is refused here.
 */
const EXPECTED_SESSIONS_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;
const sessionsThisHour = new AttemptLimiter({ windowMs: HOUR_MS });
const reportedHours = new TtlCache<number>({ ttlMs: HOUR_MS });

/** Tests only. */
export function resetPluginSessionCounts(): void {
  sessionsThisHour.clear();
  reportedHours.clear();
}

function countNewSession(instanceId: string): void {
  if (sessionsThisHour.take([{ key: instanceId, limit: EXPECTED_SESSIONS_PER_HOUR }]) === null) return;
  const hourEndsAt = sessionsThisHour.windowEndsAt(instanceId);
  if (hourEndsAt === null || reportedHours.get(instanceId) === hourEndsAt) return;
  reportedHours.set(instanceId, hourEndsAt, { expiresAt: hourEndsAt });
  reportError(new Error("An OBS plugin opened more than 10 sessions in an hour"), "plugin-sessions.many-sessions", {
    instanceId,
  });
}

/** Stores a session under a free wire id. null when the token was revoked or replaced since it was checked. */
async function storeSession(
  session: Omit<PluginSessionInsert, "wire_id">,
): Promise<{ wire_id: string; expires_at: string } | null> {
  for (let attempt = 0; attempt < MAX_WIRE_ID_ATTEMPTS; attempt++) {
    const stored = await insertPluginSession(supabase, { ...session, wire_id: newWireId() });
    if (stored !== "wire_id_taken") return stored;
  }
  throw new Error("No free wire id for a plugin session");
}

export interface CreatedPluginSession extends LiveSessionExpiry {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  ingest: LiveIngestEndpoint[];
  latency_ms: number;
  /** The OBS the token belongs to. */
  instance: { id: string; name: string };
  /** Whose streams it shows. The name is empty for an account without one. */
  account: { display_name: string };
}

export type CreatePluginSessionResult =
  | { ok: true; session: CreatedPluginSession }
  | PluginRefusal
  | { ok: false; reason: "no_access" | "unavailable" };

export interface CreatePluginRequest extends PluginRequest {
  /** The plugin's version "x.y.z" from its User-Agent, or null. */
  clientBuild: string | null;
}

/** POST /api/obs-plugin/sessions */
export async function createPluginSession({
  clientBuild,
  ...request
}: CreatePluginRequest): Promise<CreatePluginSessionResult> {
  const auth = await authorizePlugin(request, "create");
  if (!auth.ok) return auth;
  const { instance } = auth;
  try {
    if (!(await accountMayOpenSession(instance.userId))) return { ok: false, reason: "no_access" };

    const [nodes, phoneNodeIds, names] = await Promise.all([
      loadLiveNodes(),
      listOpenLiveSessionNodeIds(supabase, instance.userId),
      getUserNames(supabase, [instance.userId]),
    ]);
    if (!nodes) return { ok: false, reason: "failed" };
    const { ingest, nodeId } = pickPluginTarget(nodes, phoneNodeIds);
    if (ingest.length === 0) return { ok: false, reason: "unavailable" };

    const secret = newSessionSecret();
    const encrypted = encryptToken(secret);
    const stored = await storeSession({
      instance_id: instance.id,
      token_hash: instance.tokenHash,
      secret_ciphertext: encrypted.ciphertext,
      secret_iv: encrypted.iv,
      secret_tag: encrypted.authTag,
      protocol_version: LIVE_PROTOCOL_VERSION,
      created_ip: ipAddress.safeParse(request.ip).success ? request.ip : null,
      lifetime_s: env.LIVE_PLUGIN_SESSION_LIFETIME_S,
      node_id: nodeId,
      client_build: clientBuild,
    });
    if (!stored) return { ok: false, reason: "invalid_token" };
    countNewSession(instance.id);
    return {
      ok: true,
      session: {
        session_id: stored.wire_id,
        session_secret: secret,
        protocol_version: LIVE_PROTOCOL_VERSION,
        ingest,
        ...sessionExpiry(stored.expires_at, env.LIVE_PLUGIN_SESSION_LIFETIME_S),
        latency_ms: pluginSessionLatencyMs(),
        instance: { id: instance.id, name: pluginDisplayName(instance.name) },
        account: { display_name: pluginDisplayName(names.get(instance.userId) ?? "") },
      },
    };
  } catch (err) {
    reportThrottled(err, "plugin-sessions.create", { instanceId: instance.id });
    return { ok: false, reason: "failed" };
  }
}

/** A session of the caller's own instance. `wireId` is null for an id that can't exist. */
export interface PluginSessionRequest extends PluginRequest {
  wireId: string | null;
}

export type RenewPluginSessionResult =
  | { ok: true; session: LiveSessionExpiry & { session_id: string } }
  | PluginRefusal
  | { ok: false; reason: "not_found" };

/** False also when it can't be read: then the session keeps running where it is. */
async function shouldMoveNode(wireId: string, instance: PluginInstance): Promise<boolean> {
  try {
    const [nodes, session, phoneNodeIds] = await Promise.all([
      loadLiveNodes(),
      getPluginSessionByWireId(supabase, wireId),
      listOpenLiveSessionNodeIds(supabase, instance.userId),
    ]);
    if (!nodes || session?.instance_id !== instance.id) return false;
    return belongsOnOtherNode(nodes, session.node_id, phoneNodeIds);
  } catch (err) {
    reportThrottled(err, "plugin-sessions.check-node", { instanceId: instance.id });
    return false;
  }
}

/**
 * POST /api/obs-plugin/sessions/:session_id/renew: the session, with the same
 * id and secret, lasts LIVE_PLUGIN_SESSION_LIFETIME_S from now.
 *
 * "not_found" for every session that can't go on: unknown, another instance's,
 * over, of an account without access, or on a node it should leave. The plugin
 * then uses it until it runs out and opens a new one.
 */
export async function renewPluginSession({
  wireId,
  ...request
}: PluginSessionRequest): Promise<RenewPluginSessionResult> {
  const auth = await authorizePlugin(request, "renew");
  if (!auth.ok) return auth;
  const { instance } = auth;
  if (!wireId) return { ok: false, reason: "not_found" };
  try {
    if (!(await accountMayKeepSessions(instance.userId))) return { ok: false, reason: "not_found" };
    if (await shouldMoveNode(wireId, instance)) return { ok: false, reason: "not_found" };
    const lifetimeS = env.LIVE_PLUGIN_SESSION_LIFETIME_S;
    const renewed = await renewPluginSessionForInstance(supabase, wireId, instance.id, lifetimeS);
    if (!renewed) return { ok: false, reason: "not_found" };
    return { ok: true, session: { session_id: renewed.wire_id, ...sessionExpiry(renewed.expires_at, lifetimeS) } };
  } catch (err) {
    reportThrottled(err, "plugin-sessions.renew", { instanceId: instance.id });
    return { ok: false, reason: "failed" };
  }
}

export type EndPluginSessionResult = { ok: true } | PluginRefusal | { ok: false; reason: "not_found" };

/**
 * POST /api/obs-plugin/sessions/:session_id/end. ok also for a session that is
 * already over. An account without a plan, or a banned one, can still end its
 * session: that only stops something.
 */
export async function endPluginSession({ wireId, ...request }: PluginSessionRequest): Promise<EndPluginSessionResult> {
  const auth = await authorizePlugin(request, "end");
  if (!auth.ok) return auth;
  const { instance } = auth;
  if (!wireId) return { ok: false, reason: "not_found" };
  try {
    const ended = await endPluginSessionForInstance(supabase, wireId, instance.id);
    return ended ? { ok: true } : { ok: false, reason: "not_found" };
  } catch (err) {
    reportThrottled(err, "plugin-sessions.end", { instanceId: instance.id });
    return { ok: false, reason: "failed" };
  }
}
