import { Hono, type Context } from "hono";
import { env } from "@/env";
import { clientIp } from "@/middleware/security/client-ip";
import { clientBuildString, OBS_PLUGIN_PRODUCT, PLUGIN_UPDATE_MESSAGE, refuseOldClient } from "@/modules/live-sessions/client-version";
import { parseWireId } from "@/modules/live-sessions/credentials";
import { listPluginFeeds } from "@/modules/obs-plugin/feeds";
import { createPluginSession, endPluginSession, renewPluginSession } from "@/modules/obs-plugin/sessions";

// /api/obs-plugin: the StreamWizard OBS plugin, authenticated with its plugin
// token (Authorization: Bearer swlp_…), no Supabase session. Mounted before
// the "/api/*" CORS and Supabase middleware in app.ts, and exempt from the
// 401 IP lockout (brute-force.ts): a revoked OBS must not lock out the phone
// app on the same IP. Its own limits are in sessions.ts.
//
// 401 means "this token is dead": the plugin deletes it and stops asking.
// 403 means "keep the token, the account has no access now". No answer is
// cached, and the token, the secret and the Authorization header are never
// logged.

/** One answer for a missing, malformed, unknown or revoked token. */
const INVALID_TOKEN = { error: "Invalid plugin token" };
const NO_ACCESS = { error: "This account has no access to StreamWizard Live" };
const SESSION_NOT_FOUND = { error: "Session not found" };

function tooManyAttempts(c: Context, retryAfterSeconds: number) {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json({ error: "Too many attempts. Try again later." }, 429);
}

export const obsPluginRoutes = new Hono();

obsPluginRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

// The account's feeds for the plugin's picker: id and name, never a key.
obsPluginRoutes.get("/feeds", async (c) => {
  const result = await listPluginFeeds({ authorization: c.req.header("Authorization"), ip: clientIp(c) });
  if (result.ok) return c.json({ feeds: result.feeds });
  switch (result.reason) {
    case "rate_limited":
      return tooManyAttempts(c, result.retryAfterSeconds);
    case "invalid_token":
      return c.json(INVALID_TOKEN, 401);
    case "no_access":
      return c.json(NO_ACCESS, 403);
    case "failed":
      return c.json({ error: "Could not list the feeds" }, 500);
  }
});

// A new session on every call; the instance's open ones are revoked. The
// only answer that carries a session secret, once.
obsPluginRoutes.post("/sessions", async (c) => {
  const tooOld = refuseOldClient(c, OBS_PLUGIN_PRODUCT, env.LIVE_PLUGIN_MIN_VERSION, PLUGIN_UPDATE_MESSAGE);
  if (tooOld) return tooOld;
  const result = await createPluginSession({
    authorization: c.req.header("Authorization"),
    ip: clientIp(c),
    clientBuild: clientBuildString(c.req.header("User-Agent"), OBS_PLUGIN_PRODUCT),
  });
  if (result.ok) return c.json(result.session, 201);
  switch (result.reason) {
    case "rate_limited":
      return tooManyAttempts(c, result.retryAfterSeconds);
    case "invalid_token":
      return c.json(INVALID_TOKEN, 401);
    case "no_access":
      return c.json(NO_ACCESS, 403);
    case "unavailable":
      return c.json({ error: "Live streaming is not available right now" }, 503);
    case "failed":
      return c.json({ error: "Could not start the session" }, 500);
  }
});

// Extends the session in place (same id and secret) to now plus the
// lifetime. Every session that can't be renewed gets the same 404.
obsPluginRoutes.post("/sessions/:session_id/renew", async (c) => {
  const result = await renewPluginSession({
    authorization: c.req.header("Authorization"),
    ip: clientIp(c),
    wireId: parseWireId(c.req.param("session_id")),
  });
  if (result.ok) return c.json(result.session);
  switch (result.reason) {
    case "rate_limited":
      return tooManyAttempts(c, result.retryAfterSeconds);
    case "invalid_token":
      return c.json(INVALID_TOKEN, 401);
    case "not_found":
      return c.json(SESSION_NOT_FOUND, 404);
    case "failed":
      return c.json({ error: "Could not renew the session" }, 500);
  }
});

obsPluginRoutes.post("/sessions/:session_id/end", async (c) => {
  const result = await endPluginSession({
    authorization: c.req.header("Authorization"),
    ip: clientIp(c),
    wireId: parseWireId(c.req.param("session_id")),
  });
  if (result.ok) return c.body(null, 204);
  switch (result.reason) {
    case "rate_limited":
      return tooManyAttempts(c, result.retryAfterSeconds);
    case "invalid_token":
      return c.json(INVALID_TOKEN, 401);
    case "not_found":
      return c.json(SESSION_NOT_FOUND, 404);
  }
});
