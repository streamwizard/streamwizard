import type { Server } from "bun";
import type { Context, Next } from "hono";
import { getBunServer } from "hono/bun";

// Bun closes a connection on which nothing moves for idleTimeout seconds
// (index.ts), also while the route is still working. Creates, starts, stops,
// deletes and uploads pull images, sync S3 or wait for the instance lock, all
// without sending a byte, so they opt out. Mounted after auth.
export async function noIdleTimeout(c: Context, next: Next) {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    // No env when the app is called without a server (app.request in tests).
    if (c.env) getBunServer<Server<unknown>>(c)?.timeout(c.req.raw, 0);
  }
  await next();
}
