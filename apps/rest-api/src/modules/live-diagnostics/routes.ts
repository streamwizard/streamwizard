import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { supabaseAuth } from "@/middleware/auth";
import { MAX_BODY_BYTES } from "@/modules/live-diagnostics/bundle";
import { submitDiagnostics } from "@/modules/live-diagnostics/submit";

// POST /api/live/diagnostics (SWIRL-497): the phone app's diagnostics bundle,
// sent only when the user taps Send. Mounted after the "/api/*" CORS and
// Supabase middleware in app.ts. Every answer, 401 and 413 included, is
// no-store.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };
const TOO_LARGE = { error: "The diagnostics are too large" };

export const liveDiagnosticsRoutes = new Hono();

liveDiagnosticsRoutes.use("*", async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
});

liveDiagnosticsRoutes.post(
  "/",
  supabaseAuth(),
  // Refuses a Content-Length over the cap before anything is read, and a
  // chunked body as soon as it passes the cap.
  bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json(TOO_LARGE, 413) }),
  async (c) => {
    const user = c.var.user;
    if (!user) return c.json(UNAUTHORIZED, 401);
    const result = await submitDiagnostics(user.id, () => c.req.formData());
    if (result.ok) return c.json({ ref: result.ref }, 201);
    switch (result.reason) {
      case "rate_limited":
        c.header("Retry-After", String(result.retryAfterSeconds));
        return c.json({ error: "Too many attempts. Try again later." }, 429);
      case "no_access":
        return c.json({ error: "This account has no access to StreamWizard Live" }, 403);
      case "bad_request":
        return c.json({ error: result.error }, 400);
      case "too_large":
        return c.json(TOO_LARGE, 413);
      case "secret":
        return c.json({ error: "This file looks like it holds a secret", file: result.file }, 422);
      case "failed":
        return c.json({ error: "Could not store the diagnostics" }, 500);
    }
  },
);
