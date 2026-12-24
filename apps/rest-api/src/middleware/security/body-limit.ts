// middleware/security/body-limit.ts
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

/**
 * The largest request body of a route. The biggest usual ones, a draft from an
 * agent (512 KB) and an EventSub event (tens of KB), stay well under it. A route
 * may set a lower limit of its own; one that needs more goes in LARGER_BODIES.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Routes that need more, by path. */
export const LARGER_BODIES: Readonly<Record<string, number>> = {
  // An ingest node's stats: 5000 rows at most, of about 350 bytes each.
  "/api/ingest-nodes/session-stats": 2 * MAX_BODY_BYTES,
};

/**
 * Routes with a limit of their own, by path. They check who is asking first and
 * read nothing before that, so a large body is never taken in for a request
 * that is refused.
 */
const OWN_LIMIT: ReadonlySet<string> = new Set(["/api/live/diagnostics"]);

const limitOf = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "Payload too large" }, 413) });

/**
 * Answers 413 to a larger body. One that says its size is refused before it is
 * read; one that doesn't is read up to the limit.
 */
export function limitBody(): MiddlewareHandler {
  const usual = limitOf(MAX_BODY_BYTES);
  const larger = new Map(Object.entries(LARGER_BODIES).map(([path, bytes]) => [path, limitOf(bytes)]));
  return (c, next) => (OWN_LIMIT.has(c.req.path) ? next() : (larger.get(c.req.path) ?? usual)(c, next));
}
