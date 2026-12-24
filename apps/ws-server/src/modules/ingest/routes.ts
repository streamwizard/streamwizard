import { z } from "zod";
import { ingestSessionRegistrationSchema } from "@repo/schemas/ws-server";
import { trackWsAuthFailure } from "@repo/metrics";
import { badRequest, parseJsonBody } from "@/lib/parse-body";
import { authorizeService, serviceAuthConfigured } from "@/middleware/service-auth";
import { sendToIngestNode } from "./node-sockets";
import { ingestSessions } from "./sessions";

const SESSION_END = /^\/internal\/ingest-sessions\/([^/]+)\/end$/;
const SESSION_RESET_LATENCY = /^\/internal\/ingest-sessions\/([^/]+)\/reset-latency$/;

// The live ingest session registry (sessions.ts), fed by rest-api when
// it opens and ends a session for a node, and the delay reset of a running
// session. Only rest-api may call these.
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
 * Asks the node of a running session to put a delay that grew by itself back to
 * where the session started. 404 for a session that isn't running, 503 when its
 * node isn't connected here. A 200 means the node's socket took the message:
 * nodes don't answer it, and one that doesn't know the message ignores it.
 */
export async function handleResetIngestLatency(req: Request, sessionId: string): Promise<Response> {
  const denied = await authorizeIngestSessions(req);
  if (denied) return denied;
  const id = z.uuid().safeParse(sessionId);
  if (!id.success) return badRequest();

  // The lookups are counted per session here: after a restart of ws-server many
  // resets can come at once, and counted together some would look like a 404.
  const session = await ingestSessions.resolve(id.data, `reset-latency:${id.data}`);
  if (!session?.nodeId || session.endedAt !== undefined) return new Response("Not Found", { status: 404 });

  const sent = sendToIngestNode(session.nodeId, JSON.stringify({ kind: "reset_latency", session_id: id.data }));
  if (sent === 0) return new Response("Node Not Connected", { status: 503 });
  return Response.json({ ok: true });
}

/** The ingest module's HTTP routes, or null when the path isn't one of them. */
export function ingestRoutes(req: Request, pathname: string): Promise<Response> | null {
  if (pathname === "/internal/ingest-sessions") return handleRegisterIngestSession(req);
  const end = SESSION_END.exec(pathname);
  if (end) return handleEndIngestSession(req, end[1]!);
  const resetLatency = SESSION_RESET_LATENCY.exec(pathname);
  if (resetLatency) return handleResetIngestLatency(req, resetLatency[1]!);
  return null;
}
