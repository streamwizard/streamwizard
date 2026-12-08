import { z } from "zod";
import { revokeRequestSchema } from "@repo/schemas/ws-server";
import { trackWsAuthFailure } from "@repo/metrics";
import { badRequest, parseJsonBody } from "@/lib/parse-body";
import { authorizeService, serviceAuthConfigured } from "@/middleware/service-auth";
import { getBotSockets } from "@/modules/monitor/broadcast";
import { publishToClusterWithRetry } from "@/modules/cluster/relay";
import { REVOKED_CLOSE_CODE, revokeUser } from "./revoke";

// Server-to-server credential revocation. The apps call it right after a
// change that should end live sockets: an overlay key reset or scene delete
// ("scene": re-check that user's overlay tokens), a ban or account deletion
// ("all"). See revoke.ts.
export async function handleInternalRevoke(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  if (!serviceAuthConfigured("revoke")) {
    return new Response("Not Found", { status: 404 });
  }
  const auth = await authorizeService(req.headers.get("authorization"), "revoke");
  if (!auth.ok) {
    trackWsAuthFailure("bot", "invalid_bot_key");
    return new Response("Unauthorized", { status: 401 });
  }

  const body = await parseJsonBody(req, revokeRequestSchema);
  if (!body) return badRequest();

  // `closed` counts this replica's sockets only; the others close theirs from
  // the cluster event. The publish is retried here for ~2.5 s (callers don't
  // retry); after that 503 says the other replicas may still hold sockets,
  // which their resync after the outage re-checks.
  const [published, closed] = await Promise.all([
    publishToClusterWithRetry({ kind: "revoke", ...body }),
    revokeUser(body.userId, body.scope),
  ]);
  if (closed > 0) console.log(`[revoke] user=${body.userId} scope=${body.scope} closed=${closed}`);
  if (!published) return Response.json({ ok: false, closed, error: "cluster unavailable" }, { status: 503 });
  return Response.json({ ok: true, closed });
}

const NODE_REVOKE = /^\/internal\/ingest-nodes\/([^/]+)\/revoke$/;

/** Closes every live socket of one ingest node (it was deleted). The node
 *  can't open a new one: rest-api only signs ingest-node tokens for a node
 *  that still exists. */
export async function handleRevokeIngestNode(req: Request, nodeId: string): Promise<Response> {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  if (!serviceAuthConfigured("revoke")) return new Response("Not Found", { status: 404 });
  const auth = await authorizeService(req.headers.get("authorization"), "revoke");
  if (!auth.ok) {
    trackWsAuthFailure("bot", "invalid_bot_key");
    return new Response("Unauthorized", { status: 401 });
  }
  const id = z.uuid().safeParse(nodeId);
  if (!id.success) return badRequest();

  // Local count only; publish retried, then 503, like /internal/revoke.
  const published = publishToClusterWithRetry({ kind: "revoke-node", nodeId: id.data });
  const closed = closeIngestNode(id.data);
  if (closed > 0) console.log(`[revoke] ingest node=${id.data} closed=${closed}`);
  if (!(await published)) return Response.json({ ok: false, closed, error: "cluster unavailable" }, { status: 503 });
  return Response.json({ ok: true, closed });
}

/** Closes this replica's sockets of one ingest node. Also the cluster handler. */
export function closeIngestNode(nodeId: string): number {
  let closed = 0;
  for (const ws of getBotSockets().values()) {
    if (ws.data.role === "ingest-node" && ws.data.ingestNodeId === nodeId) {
      ws.close(REVOKED_CLOSE_CODE, "node revoked");
      closed++;
    }
  }
  return closed;
}

/** The revoke module's HTTP routes, or null when the path isn't one of them. */
export function revokeRoutes(req: Request, pathname: string): Promise<Response> | null {
  if (pathname === "/internal/revoke") return handleInternalRevoke(req);
  const revokeNode = NODE_REVOKE.exec(pathname);
  if (revokeNode) return handleRevokeIngestNode(req, revokeNode[1]!);
  return null;
}
