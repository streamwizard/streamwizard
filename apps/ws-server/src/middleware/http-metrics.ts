import { trackHttpRequest } from "@repo/metrics";

const APP = "ws-server";

// The path becomes a metrics tag, so an id must not be part of it and a path
// we don't serve must not add a new one.
const FIXED_ROUTES = new Set(["/ws", "/internal/broadcast", "/internal/revoke", "/internal/ingest-sessions"]);
const ID_ROUTE = /^\/internal\/(?:(ingest-sessions)\/[^/]+\/(end|reset-latency)|(ingest-nodes)\/[^/]+\/(revoke))$/;

function routeOf(pathname: string): string {
  if (FIXED_ROUTES.has(pathname)) return pathname;
  const match = ID_ROUTE.exec(pathname);
  return match ? `/internal/${match[1] ?? match[3]}/:id/${match[2] ?? match[4]}` : "/*";
}

/**
 * Counts one request: /internal calls, and /ws only when the upgrade was
 * refused (no response means it became a socket). /health is left out, as in
 * rest-api: a probe every few seconds would hide what real requests do.
 */
export async function withHttpMetrics(req: Request, handle: () => Promise<Response | undefined>): Promise<Response | undefined> {
  const { pathname } = new URL(req.url);
  if (pathname === "/health") return handle();
  const start = performance.now();
  let status: number | undefined = 500; // what Bun answers when the handler throws
  try {
    const response = await handle();
    status = response?.status;
    return response;
  } finally {
    if (status !== undefined) trackHttpRequest(req.method, routeOf(pathname), status, performance.now() - start, APP);
  }
}
