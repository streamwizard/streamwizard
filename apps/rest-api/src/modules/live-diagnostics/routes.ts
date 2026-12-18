import type { Server } from "bun";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { supabaseAuth } from "@/middleware/auth";
import { MAX_BODY_BYTES } from "@/modules/live-diagnostics/bundle";
import { trackLiveFailures } from "@/modules/live-sessions/api-errors";
import { admitDiagnostics, submitDiagnostics } from "@/modules/live-diagnostics/submit";

// POST /api/live/diagnostics (SWIRL-497): the phone app's diagnostics bundle,
// sent only when the user taps Send. Mounted after the "/api/*" CORS and
// Supabase middleware in app.ts. Every answer, 401 and 413 included, is
// no-store. Order: sign-in, a Content-Length over the cap (not counted),
// then the rate limit and Live access, then the body cap for a chunked body.
// Nothing reads the body before all of them said yes.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };
const TOO_LARGE = { error: "The diagnostics are too large" };
/** Bun closes a socket idle for 10 s; a 25 MiB bundle on a slow uplink plus the store takes longer. */
const REQUEST_TIMEOUT_S = 120;

export const liveDiagnosticsRoutes = new Hono();

liveDiagnosticsRoutes.use("*", async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
});

/** Refuses a declared size over the cap, then counts the attempt and checks Live access, before any of the body is read. */
const admit: MiddlewareHandler = async (c, next) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  if (Number(c.req.header("Content-Length") ?? 0) > MAX_BODY_BYTES) return c.json(TOO_LARGE, 413);
  const result = await admitDiagnostics(user.id);
  if (result.ok) {
    // Under Bun.serve, Hono's env is the server. Absent in tests (app.request).
    (c.env as Server<unknown> | undefined)?.timeout?.(c.req.raw, REQUEST_TIMEOUT_S);
    return next();
  }
  c.set("liveFailReason", result.reason);
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "no_access":
      return c.json({ error: "This account has no access to StreamWizard Live" }, 403);
    case "failed":
      return c.json({ error: "Could not store the diagnostics" }, 500);
  }
};

liveDiagnosticsRoutes.post(
  "/",
  trackLiveFailures("diagnostics"),
  supabaseAuth(),
  admit,
  bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json(TOO_LARGE, 413) }),
  async (c) => {
    const result = await submitDiagnostics(c.var.user!.id, () => c.req.formData());
    if (result.ok) return c.json({ ref: result.ref }, 201);
    c.set("liveFailReason", result.reason);
    switch (result.reason) {
      case "bad_request":
        return c.json({ error: result.error }, 400);
      case "too_large":
        return c.json(TOO_LARGE, 413);
      case "secret":
        // `file` is the file name, or the meta field (note, device, app_version, android).
        return c.json({ error: "This file looks like it holds a secret", file: result.file }, 422);
      case "failed":
        return c.json({ error: "Could not store the diagnostics" }, 500);
    }
  },
);
