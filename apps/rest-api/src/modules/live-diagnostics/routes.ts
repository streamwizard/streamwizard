import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getBunServer } from "hono/bun";
import { supabaseAuth } from "@/middleware/auth";
import type { DiagnosticsIntake } from "@/modules/live-diagnostics/submit";
import { trackLiveFailures } from "@/modules/live-sessions/api-errors";

// POST /api/live/diagnostics: what the StreamWizard Live app sends when the user
// taps Send. Mounted after the "/api/*" CORS and Supabase middleware in app.ts.
// The general body limit leaves this route alone (middleware/security/body-limit.ts),
// so the order here matters: sign-in, the declared size and type, the rate limit
// and Live access, then the size of what arrives. Nothing reads the body before that.

/** The bucket takes files up to this size too. */
export const MAX_DIAGNOSTICS_BYTES = 25 * 1024 * 1024;
/** Bun closes a connection that is quiet for 10 seconds, and this one may be a phone with little signal. */
const ANSWER_WITHIN_S = 120;

/** formData() also reads a url-encoded body; the contract takes multipart only. */
const MULTIPART = /^multipart\/form-data\s*(;|$)/i;

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };
const NOT_MULTIPART = { error: "Expected multipart/form-data" };
const TOO_LARGE = { error: "The diagnostics are too large" };
const FAILED = { error: "Could not store the diagnostics" };

export function createLiveDiagnosticsRoutes(intake: DiagnosticsIntake): Hono {
  const routes = new Hono();

  // Every answer, the 401 and the 413 included.
  routes.use("*", async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });

  const admit: MiddlewareHandler = async (c, next) => {
    const user = c.var.user;
    if (!user) return c.json(UNAUTHORIZED, 401);
    if (Number(c.req.header("Content-Length") ?? 0) > MAX_DIAGNOSTICS_BYTES) return c.json(TOO_LARGE, 413);
    if (!MULTIPART.test(c.req.header("Content-Type") ?? "")) return c.json(NOT_MULTIPART, 400);
    const result = await intake.admit(user.id);
    if (result.ok) {
      getBunServer<Partial<Bun.Server<unknown>>>(c)?.timeout?.(c.req.raw, ANSWER_WITHIN_S);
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
        return c.json(FAILED, 500);
    }
  };

  routes.post(
    "/",
    trackLiveFailures("diagnostics"),
    supabaseAuth(),
    admit,
    bodyLimit({ maxSize: MAX_DIAGNOSTICS_BYTES, onError: (c) => c.json(TOO_LARGE, 413) }),
    async (c) => {
      const user = c.var.user;
      if (!user) return c.json(UNAUTHORIZED, 401);
      const result = await intake.submit(user.id, () => c.req.formData());
      if (result.ok) return c.json({ ref: result.ref }, 201);
      c.set("liveFailReason", result.reason);
      switch (result.reason) {
        case "bad_request":
          return c.json({ error: result.error }, 400);
        case "too_large":
          return c.json(TOO_LARGE, 413);
        case "secret":
          return c.json({ error: "This file looks like it holds a secret", file: result.file }, 422);
        case "failed":
          return c.json(FAILED, 500);
      }
    },
  );

  return routes;
}
