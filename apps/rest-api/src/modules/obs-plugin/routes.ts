import { type Context, Hono } from "hono";
import { env } from "@/env";
import { clientIp } from "@/middleware/security/client-ip";
import { clientBuildString, OBS_PLUGIN_PRODUCT, updateRequired } from "@/modules/live-sessions/client-version";
import { parseWireId } from "@/modules/live-sessions/credentials";
import type { PluginRefusal, PluginRequest } from "@/modules/obs-plugin/authorize";
import { listPluginFeeds } from "@/modules/obs-plugin/feeds";
import { createPluginSession, endPluginSession, renewPluginSession } from "@/modules/obs-plugin/sessions";

// /api/obs-plugin: called by the StreamWizard plugin in OBS (plugins/obs, its
// client is crates/plugin-auth) with its plugin token as the Bearer token.
// There is no user session, so app.ts mounts it before the "/api/*" middleware.
// Its own limits are in authorize.ts.
//
// The status tells the plugin what to do. 401: delete the token and stop. 403:
// keep the token and ask again later. 404 on a renewal: stop renewing. 5xx: try
// again soon. The answers carry secrets, so never log a body.

type Refusal = PluginRefusal | { ok: false; reason: "no_access" | "not_found" | "unavailable" };

const REFUSALS = {
  invalid_token: { status: 401, error: "Invalid plugin token" },
  no_access: { status: 403, error: "This account has no access to StreamWizard Live" },
  not_found: { status: 404, error: "Session not found" },
  unavailable: { status: 503, error: "Live streaming is not available right now" },
} as const satisfies Record<Exclude<Refusal["reason"], "rate_limited" | "failed">, { status: number; error: string }>;

function refuse(c: Context, refusal: Refusal, failed: string) {
  if (refusal.reason === "rate_limited") {
    c.header("Retry-After", String(refusal.retryAfterSeconds));
    return c.json({ error: "Too many attempts. Try again later." }, 429);
  }
  if (refusal.reason === "failed") return c.json({ error: failed }, 500);
  const { status, error } = REFUSALS[refusal.reason];
  return c.json({ error }, status);
}

const pluginRequest = (c: Context): PluginRequest => ({
  authorization: c.req.header("Authorization"),
  ip: clientIp(c),
});

export const obsPluginRoutes = new Hono();

obsPluginRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

obsPluginRoutes.get("/feeds", async (c) => {
  const result = await listPluginFeeds(pluginRequest(c));
  return result.ok ? c.json({ feeds: result.feeds }) : refuse(c, result, "Could not list the feeds");
});

// The only answer with a session's secret.
obsPluginRoutes.post("/sessions", async (c) => {
  const userAgent = c.req.header("User-Agent");
  const tooOld = updateRequired(userAgent, OBS_PLUGIN_PRODUCT, env.LIVE_PLUGIN_MIN_VERSION);
  if (tooOld) return c.json(tooOld, 426);
  const result = await createPluginSession({
    ...pluginRequest(c),
    clientBuild: clientBuildString(userAgent, OBS_PLUGIN_PRODUCT),
  });
  return result.ok ? c.json(result.session, 201) : refuse(c, result, "Could not start the session");
});

obsPluginRoutes.post("/sessions/:session_id/renew", async (c) => {
  const result = await renewPluginSession({ ...pluginRequest(c), wireId: parseWireId(c.req.param("session_id")) });
  return result.ok ? c.json(result.session) : refuse(c, result, "Could not renew the session");
});

obsPluginRoutes.post("/sessions/:session_id/end", async (c) => {
  const result = await endPluginSession({ ...pluginRequest(c), wireId: parseWireId(c.req.param("session_id")) });
  return result.ok ? c.body(null, 204) : refuse(c, result, "Could not end the session");
});
