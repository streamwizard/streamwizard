import { commit } from "@repo/sentry/commit";
import { withHttpMetrics } from "@/middleware/http-metrics";
import { broadcastRoutes } from "@/modules/broadcast/routes";
import { handleUpgrade } from "@/modules/connections/upgrade";
import { websocketHandlers } from "@/modules/connections/socket";
import { ingestRoutes } from "@/modules/ingest/routes";
import { revokeRoutes } from "@/modules/revoke/routes";
import type { ConnectionData } from "@/types/connections";

type BunServer = import("bun").Server<ConnectionData>;

/**
 * The plain-HTTP surface: a liveness probe plus each module's internal routes
 * for processes that hold no bot socket (the Next apps and rest-api), each
 * gated by a service token (middleware/service-auth.ts). Everything else is a
 * WebSocket upgrade.
 */
function handleHttpRoute(req: Request, pathname: string): Promise<Response> | Response | null {
  if (pathname === "/health") return Response.json({ ok: true, commit });
  return broadcastRoutes(req, pathname) ?? revokeRoutes(req, pathname) ?? ingestRoutes(req, pathname);
}

/** Bun.serve `fetch`: HTTP routes first, then the /ws upgrade. */
export function fetch(req: Request, server: BunServer): Promise<Response | undefined> {
  return withHttpMetrics(req, async () => handleHttpRoute(req, new URL(req.url).pathname) ?? handleUpgrade(req, server));
}

export const websocket = websocketHandlers;
