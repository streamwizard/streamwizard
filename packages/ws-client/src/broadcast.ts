/**
 * Server-to-server fan-out into a user's ws-server room.
 *
 * ws-server exposes POST /internal/broadcast as the injection point for
 * processes that hold no bot socket (the Next apps and rest-api). Every caller
 * used to hand-roll the same fetch: ws:// → http:// rewrite, bearer secret,
 * 3s timeout. They differ only in what they do with a failure, so this returns
 * a typed result instead of deciding for them.
 *
 * Each call carries a fresh 60-second service token for that one action, signed
 * with the service's WS_SERVICE_SIGNING_JWK (@repo/service-token). Without a
 * key the call is skipped as "unconfigured", and that is reported here, so
 * callers don't have to.
 */

import type { IngestSessionRegistration, RevokeRequest } from "@repo/schemas/ws-server";
import { serviceAuthHeader, type ServiceScope } from "@repo/service-token";
import { z } from "zod";
import { reportMissingKey } from "./missing-key";

export type { IngestSessionRegistration };

export interface BroadcastConfig {
  /** ws-server base URL. `ws://`/`wss://` is rewritten to http(s) automatically. */
  wsServerUrl: string | null | undefined;
  /** Defaults to 3s — a push must never outlive the request that triggered it. */
  timeoutMs?: number;
}

export type BroadcastResult =
  /**
   * Delivered to ws-server. `delivered` (broadcast only) says whether an open
   * socket of the user that listens to this message type got it; undefined
   * when ws-server didn't say.
   */
  | { ok: true; delivered?: boolean }
  /** No ws-server URL, or no signing key — pushes are off here. */
  | { ok: false; reason: "unconfigured" }
  /** ws-server answered, but not with 2xx. */
  | { ok: false; reason: "status"; status: number }
  /** Never reached ws-server (DNS, connection refused, timeout). */
  | { ok: false; reason: "network"; error: unknown }
  /** No token: WS_SERVICE_SIGNING_JWK is unusable, or the key is in Infisical KMS and Infisical doesn't answer. */
  | { ok: false; reason: "signing"; error: unknown };

export function toHttpUrl(wsServerUrl: string): string {
  return wsServerUrl.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
}

const SCOPE_BY_PATH = {
  "/internal/broadcast": "broadcast",
  "/internal/revoke": "revoke",
} as const satisfies Record<string, ServiceScope>;
export type InternalPath = keyof typeof SCOPE_BY_PATH;

/** POST to one of ws-server's service-gated `/internal/*` endpoints. */
export function postInternal(path: InternalPath, body: unknown, config: BroadcastConfig): Promise<BroadcastResult> {
  return postScoped(path, SCOPE_BY_PATH[path], body, config);
}

async function postScoped(
  path: string,
  scope: ServiceScope,
  body: unknown,
  config: BroadcastConfig,
): Promise<BroadcastResult> {
  const { wsServerUrl, timeoutMs = 3_000 } = config;
  if (!wsServerUrl) return { ok: false, reason: "unconfigured" };

  let authorization: string | null;
  try {
    authorization = await serviceAuthHeader(scope);
  } catch (error) {
    return { ok: false, reason: "signing", error };
  }
  if (!authorization) {
    reportMissingKey("ws-server", "WS_SERVICE_SIGNING_JWK is not set; live pushes are off");
    return { ok: false, reason: "unconfigured" };
  }

  try {
    const res = await fetch(`${toHttpUrl(wsServerUrl)}${path}`, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: "status", status: res.status };
    return { ok: true, delivered: await readDelivered(res) };
  } catch (error) {
    return { ok: false, reason: "network", error };
  }
}

const deliveredSchema = z.object({ delivered: z.boolean() });

/** `{ delivered }` from a broadcast answer; undefined for any other body. */
async function readDelivered(res: Response): Promise<boolean | undefined> {
  const parsed = deliveredSchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data.delivered : undefined;
}

/** With `sceneId`, only an open browser source of that overlay counts as `delivered`; everyone in the room still gets it. */
export function broadcastToUser(
  userId: string,
  type: string,
  payload: unknown,
  { sceneId, ...config }: BroadcastConfig & { sceneId?: string },
): Promise<BroadcastResult> {
  return postInternal("/internal/broadcast", { userId, type, payload, ...(sceneId ? { sceneId } : {}) }, config);
}

/**
 * A push function for best-effort live updates (channel and viewer values):
 * throws when a push fails so the caller's logger sees it, and stays quiet
 * when pushes are off here (no ws-server URL or signing key).
 */
export function pushToUser(type: string, config: BroadcastConfig): (userId: string, payload: unknown) => Promise<void> {
  return async (userId, payload) => {
    const result = await broadcastToUser(userId, type, payload, config);
    if (result.ok || result.reason === "unconfigured") return;
    throw result.reason === "status" ? new Error(`internal/broadcast responded ${result.status}`) : result.error;
  };
}

/**
 * Asks ws-server to end a user's live sockets after their credential changed:
 * "scene" re-checks overlay keys (after a key reset or scene delete), "session"
 * closes dashboard sockets, "all" closes everything (ban, account deletion).
 */
export function revokeUserSockets(
  userId: string,
  scope: RevokeRequest["scope"],
  config: BroadcastConfig,
): Promise<BroadcastResult> {
  return postInternal("/internal/revoke", { userId, scope }, config);
}

/**
 * Tells ws-server about a session rest-api just opened for an ingest node, so
 * the node's live samples can be routed to the right user (scope
 * ingest-sessions). ws-server parses the body with the same schema.
 */
export function registerIngestSession(session: IngestSessionRegistration, config: BroadcastConfig): Promise<BroadcastResult> {
  return postScoped("/internal/ingest-sessions", "ingest-sessions", session, config);
}

/** Marks an ingest session ended in ws-server's registry. */
export function endIngestSessionOnWs(sessionId: string, config: BroadcastConfig): Promise<BroadcastResult> {
  return postScoped(
    `/internal/ingest-sessions/${encodeURIComponent(sessionId)}/end`,
    "ingest-sessions",
    {},
    config,
  );
}

/**
 * Asks the node of a running ingest session to put a delay that grew by itself
 * back to where the session started. ws-server answers 404 for a session that
 * isn't running and 503 when the node isn't connected.
 */
export function resetIngestLatencyOnWs(sessionId: string, config: BroadcastConfig): Promise<BroadcastResult> {
  return postScoped(
    `/internal/ingest-sessions/${encodeURIComponent(sessionId)}/reset-latency`,
    "ingest-sessions",
    {},
    config,
  );
}

/** Closes every live ws-server socket of an ingest node (after it was deleted). */
export function revokeIngestNodeSockets(nodeId: string, config: BroadcastConfig): Promise<BroadcastResult> {
  return postScoped(`/internal/ingest-nodes/${encodeURIComponent(nodeId)}/revoke`, "revoke", {}, config);
}
