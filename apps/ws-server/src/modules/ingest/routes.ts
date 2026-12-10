import { z } from "zod";
import { ingestSessionRegistrationSchema } from "@repo/schemas/ws-server";
import { trackWsAuthFailure } from "@repo/metrics";
import { badRequest, parseJsonBody } from "@/lib/parse-body";
import { authorizeService, serviceAuthConfigured } from "@/middleware/service-auth";
import { ingestSessions } from "./sessions";
import { sendToIngestNode } from "./node-sockets";

const SESSION_END = /^\/internal\/ingest-sessions\/([^/]+)\/end$/;
const SESSION_RESET_LATENCY = /^\/internal\/ingest-sessions\/([^/]+)\/reset-latency$/;

// The live ingest session registry (sessions.ts), fed by rest-api when
// it opens and ends a session for a node. Only rest-api may call these.
async function authorizeIngestSessions(req: Request): Promise<Response | null> {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  if (!serviceAuthConfigured("ingest-sessions")) return new Response("Not Found", { status: 404 });
  const auth = await authorizeService(req.headers.get("authorization"), "ingest-sessions");
  if (!auth.ok) {
    trackWsAuthFailure("bot", "invalid_bot_key");
    return new Response("Unauthorized", { status: 401 });
  }
  return null;
}

export async function handleRegisterIngestSession(req: Request): Promise<Response> {
  const denied = await authorizeIngestSessions(req);
  if (denied) return denied;

  const body = await parseJsonBody(req, ingestSessionRegistrationSchema);
  if (!body) return badRequest();
  ingestSessions.register({
    sessionId: body.session_id,
    userId: body.user_id,
    nodeId: body.node_id,
    streamKeyId: body.stream_key_id,
    label: body.label ?? null,
  });
  return Response.json({ ok: true });
}

export async function handleEndIngestSession(req: Request, sessionId: string): Promise<Response> {
  const denied = await authorizeIngestSessions(req);
  if (denied) return denied;
  const id = z.uuid().safeParse(sessionId);
  if (!id.success) return badRequest();
  ingestSessions.end(id.data);
  return Response.json({ ok: true });
}

/**
 * Asks the session's node to reset its auto-grown playout delay. The node
 * ignores ids it doesn't run and no-ops when auto-grow is off or at the start.
 * 404: unknown or ended session, or one without a node. 503: the node has no
 * socket on this ws-server (reconnecting, or on another replica, see
 * node-sockets.ts); the caller may retry.
 */
export async function handleResetIngestLatency(req: Request, sessionId: string): Promise<Response> {
  const denied = await authorizeIngestSessions(req);
  if (denied) return denied;
  const id = z.uuid().safeParse(sessionId);
  if (!id.success) return badRequest();
  // Own lookup budget per session: a shared "rest-api" budget would turn a
  // burst of resets after a ws-server restart into false 404s.
  const session = await ingestSessions.resolve(id.data, `reset:${id.data}`);
  if (!session || session.endedAt !== undefined || !session.nodeId) return new Response("Not Found", { status: 404 });
  const sent = sendToIngestNode(session.nodeId, JSON.stringify({ kind: "reset_latency", session_id: id.data }));
  if (sent === 0) return new Response("Node not connected", { status: 503 });
  return Response.json({ ok: true });
}

/** The ingest module's HTTP routes, or null when the path isn't one of them. */
export function ingestRoutes(req: Request, pathname: string): Promise<Response> | null {
  if (pathname === "/internal/ingest-sessions") return handleRegisterIngestSession(req);
  const end = SESSION_END.exec(pathname);
  if (end) return handleEndIngestSession(req, end[1]!);
  const reset = SESSION_RESET_LATENCY.exec(pathname);
  if (reset) return handleResetIngestLatency(req, reset[1]!);
  return null;
}
