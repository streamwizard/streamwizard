import { supabase } from "@repo/supabase";
import { getOverlayRoom } from "@repo/supabase/queries/overlays/overlays";
import { isGuid } from "@repo/schemas/ids";
import { trackWsAuthFailure } from "@repo/metrics";
import { clientAddress } from "@repo/client-address";
import { isRateLimited, recordBadToken } from "@/middleware/rate-limit";
import { authorizeService, serviceAuthConfigured } from "@/middleware/service-auth";
import { isIngestNodeLinked } from "@/modules/revoke/revoke";
import { overlaySocket } from "@/modules/rooms/overlay-events";
import { isRoomFull } from "@/modules/rooms/rooms";
import type { ConnectionData } from "@/types/connections";
import { parseUpgradeQuery } from "./schemas";

type BunServer = import("bun").Server<ConnectionData>;

/** Monotonic per-connection id, used for metrics and the monitor feed. */
let nextConnId = 1;

/**
 * Resolves a subscriber token to a user id. Two kinds are accepted: a Supabase
 * JWT (a signed-in dashboard user) or an overlay scene's subscriber token (a
 * browser source, which has no session). It comes from `Authorization: Bearer`
 * (native clients) or `?token=` (browser sources); both get the same checks.
 *
 * The two shapes never overlap, so each token costs at most one Supabase call
 * and anything of neither shape costs none: subscriber_token is always 32
 * random bytes as lowercase hex, a JWT is three base64url segments.
 *
 * The kind, the token and a JWT's sign-in session are kept on the socket so
 * modules/revoke can re-check them after a key reset, a scene delete, signing
 * out or an account deletion.
 */
const SCENE_TOKEN = /^[0-9a-f]{64}$/;
const JWT = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const MAX_JWT_LENGTH = 16_384;

/** The sign-in session of a JWT that Supabase has just accepted. It outlives the JWT: a renewed one has the same. */
function sessionIdOf(jwt: string): string | undefined {
  const { session_id: id } = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as { session_id?: unknown };
  return isGuid(id) ? id : undefined;
}

type Subscriber = Required<Pick<ConnectionData, "userId" | "credential">> & Pick<ConnectionData, "overlay">;

async function resolveToken(token: string): Promise<Subscriber | null> {
  if (SCENE_TOKEN.test(token)) {
    const { data: room } = await getOverlayRoom(supabase, token);
    if (!room) return null;
    return { userId: room.user_id, credential: { kind: "scene", token, sceneId: room.id }, overlay: await overlaySocket(room) };
  }

  if (token.length <= MAX_JWT_LENGTH && JWT.test(token)) {
    const {
      data: { user },
    } = await supabase.auth.getUser(token);
    return user ? { userId: user.id, credential: { kind: "session", token, sessionId: sessionIdOf(token) } } : null;
  }

  return null;
}

/** Every role ends the same way: upgrade, or report why it couldn't. */
function upgradeOrFail(
  server: BunServer,
  req: Request,
  role: ConnectionData["role"],
  data: Omit<ConnectionData, "connectedAt" | "connId">,
): Response | undefined {
  const upgraded = server.upgrade(req, {
    data: { ...data, connectedAt: Date.now(), connId: `c-${nextConnId++}` } as ConnectionData,
  });
  if (!upgraded) {
    // Ingest nodes report under the bot label, as they did when they were bots.
    trackWsAuthFailure(role === "monitor" ? "unknown" : role === "ingest-node" ? "bot" : role, "upgrade_failed");
    return new Response("Upgrade Failed", { status: 500 });
  }
  return undefined;
}

export async function handleUpgrade(req: Request, server: BunServer): Promise<Response | undefined> {
  const url = new URL(req.url);

  if (url.pathname !== "/ws") {
    return new Response("Not Found", { status: 404 });
  }

  const parsedQuery = parseUpgradeQuery(url);
  if (!parsedQuery.ok) {
    // A malformed token or channel list counts with the bad tokens.
    const invalidRole = parsedQuery.reason === "invalid_role";
    trackWsAuthFailure("unknown", invalidRole ? "invalid_role" : "invalid_token");
    return new Response(invalidRole ? "Bad Request: missing or invalid role" : "Bad Request", { status: 400 });
  }
  const { role, token, channels, types, dry_run } = parsedQuery.query;

  // --- Monitor (the sanitized ops feed; token signed by web-admin) ---
  // Browsers can't set headers on a WebSocket, so the admin page sends its
  // 60-second service token as ?token=. It fetches a fresh one before every
  // dial; the Authorization header works too, for server-side callers.
  if (role === "monitor") {
    if (!serviceAuthConfigured("monitor")) {
      return new Response("Monitor not configured", { status: 404 });
    }
    const auth = await authorizeService(req.headers.get("authorization") ?? (token ? `Bearer ${token}` : null), "monitor");
    if (!auth.ok) {
      trackWsAuthFailure("unknown", "invalid_token");
      return new Response("Unauthorized", { status: 401 });
    }
    return upgradeOrFail(server, req, "monitor", {
      role: "monitor",
      userId: "_monitor",
      source: auth.service,
      channels: new Set<string>(),
    });
  }

  // --- Bot ---
  if (role === "bot") {
    const auth = await authorizeService(req.headers.get("authorization"), "bot");
    if (!auth.ok) {
      trackWsAuthFailure("bot", "invalid_bot_key");
      return new Response("Unauthorized", { status: 401 });
    }
    return upgradeOrFail(server, req, "bot", {
      role: "bot",
      userId: "_bot",
      source: auth.service,
      channels: new Set<string>(),
    });
  }

  // --- Consumer (trusted server-side firehose: obs-auto-switcher) ---
  if (role === "consumer") {
    if (!serviceAuthConfigured("consumer")) {
      return new Response("Consumer not configured", { status: 404 });
    }
    const auth = await authorizeService(req.headers.get("authorization"), "consumer");
    if (!auth.ok) {
      trackWsAuthFailure("consumer", "invalid_bot_key");
      return new Response("Unauthorized", { status: 401 });
    }
    return upgradeOrFail(server, req, "consumer", {
      role: "consumer",
      userId: "_consumer",
      source: auth.service,
      consumerTypes: types,
      dryRun: dry_run === "1",
      channels: new Set<string>(),
    });
  }

  // --- Ingest node (one ingest node's live data; token signed by rest-api) ---
  if (role === "ingest-node") {
    if (!serviceAuthConfigured("ingest-node")) {
      return new Response("Ingest nodes not configured", { status: 404 });
    }
    const auth = await authorizeService(req.headers.get("authorization"), "ingest-node");
    const nodeId = auth.ok ? auth.claims.node : undefined;
    // Asked again here: a token is good for a minute, also when the node's key was revoked in that minute.
    if (!auth.ok || !nodeId || !(await isIngestNodeLinked(nodeId))) {
      trackWsAuthFailure("bot", "invalid_bot_key");
      return new Response("Unauthorized", { status: 401 });
    }
    return upgradeOrFail(server, req, "ingest-node", {
      role: "ingest-node",
      userId: "_bot",
      ingestNodeId: nodeId,
      source: `ingest-node:${nodeId}`,
      channels: new Set<string>(),
    });
  }

  // --- Subscriber ---
  const address = clientAddress(req.headers, server.requestIP(req)?.address);
  if (isRateLimited(address)) {
    trackWsAuthFailure("subscriber", "rate_limited");
    return new Response("Too Many Requests", { status: 429 });
  }

  // Native apps send the token in `Authorization: Bearer` so it stays out of
  // URLs; browser sources can't set WebSocket headers, so ?token= stays. A
  // header that isn't exactly one Bearer token counts as no header.
  const bearer = /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  const subscriberToken = bearer?.[1] ?? token;
  if (!subscriberToken) {
    recordBadToken(address);
    trackWsAuthFailure("subscriber", "missing_token");
    return new Response("Unauthorized: missing token", { status: 401 });
  }

  const subscriber = await resolveToken(subscriberToken);
  if (!subscriber) {
    recordBadToken(address);
    trackWsAuthFailure("subscriber", "invalid_token");
    return new Response("Unauthorized: invalid token", { status: 401 });
  }

  // Nothing between this and the upgrade may wait: upgrade() opens the socket
  // right away, so dials that come in together are counted one by one.
  if (isRoomFull(subscriber.userId, subscriber.credential.sceneId)) {
    trackWsAuthFailure("subscriber", "too_many_connections");
    return new Response("Too Many Connections", { status: 429 });
  }

  return upgradeOrFail(server, req, "subscriber", {
    role: "subscriber",
    channels,
    ...subscriber,
  });
}
