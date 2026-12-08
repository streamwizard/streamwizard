import { Hono } from "hono";
import { env } from "@/env";
import { supabaseAuth } from "@/middleware/auth";
import { clientIp } from "@/middleware/security/client-ip";
import { ANDROID_APP_PRODUCT, APP_UPDATE_MESSAGE, refuseOldClient } from "@/modules/live-sessions/client-version";
import { getCloudObsState, startCloudObs } from "@/modules/live-sessions/cloud-obs";
import { runCloudObsCommand } from "@/modules/live-sessions/cloud-obs-commands";
import { parseWireId } from "@/modules/live-sessions/credentials";
import { cloudObsCommandSchema, createLiveSessionSchema, LATENCY_MS_ERROR } from "@/modules/live-sessions/schemas";
import { listLiveRegions } from "@/modules/live-sessions/regions";
import { createLiveSession, endLiveSession, listLiveKeys, renewLiveSession } from "@/modules/live-sessions/sessions";

// /api/live: the StreamWizard Live phone app, signed in with a Supabase
// access token (Authorization: Bearer). Mounted after the "/api/*" CORS and
// Supabase middleware in app.ts. Responses that carry a session secret are
// never cached and never logged.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };
const SESSION_NOT_FOUND = { error: "Session not found" };

export const liveSessionRoutes = new Hono();

// The ingest regions the phone can pick, with a node to ping in each.
liveSessionRoutes.get("/regions", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await listLiveRegions(user.id);
  if (result.ok) return c.json(result.list);
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "no_access":
      return c.json({ error: "This account has no access to StreamWizard Live" }, 403);
    case "failed":
      return c.json({ error: "Could not list the regions" }, 500);
  }
});

// The account's active ingest keys (id and label) the phone can stream with.
liveSessionRoutes.get("/keys", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await listLiveKeys(user.id);
  if (result.ok) return c.json({ keys: result.keys });
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "failed":
      return c.json({ error: "Could not list the keys" }, 500);
  }
});

// Whether the account's Cloud OBS is running; the phone polls it while the
// pre-live screen or live view is shown.
liveSessionRoutes.get("/cloud-obs", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await getCloudObsState(user.id);
  if (result.ok) return c.json({ state: result.state });
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "failed":
      return c.json({ error: "Could not read the Cloud OBS state" }, 500);
  }
});

// Starts the account's stopped Cloud OBS. 202 while the node boots it; the
// phone then polls GET /cloud-obs.
liveSessionRoutes.post("/cloud-obs/start", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await startCloudObs(user.id);
  if (result.ok) return c.json({ state: result.state }, result.accepted ? 202 : 200);
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "no_instance":
      return c.json({ error: "No Cloud OBS on this account", code: "no_instance" }, 404);
    case "plan_required":
      return c.json({ error: "Your Cloud OBS plan isn't active.", code: "plan_required" }, 403);
    case "stream_key_not_granted":
      return c.json({ error: "Connect Twitch in StreamWizard first", code: "stream_key_not_granted" }, 409);
    case "not_configured":
      return c.json({ error: "Starting Cloud OBS is not available right now", code: "not_configured" }, 503);
    case "failed":
      return c.json({ error: "Could not start Cloud OBS", code: "failed" }, 503);
  }
});

// One OBS command on the account's running Cloud OBS (SWIRL-419): list or switch scenes.
// Errors are { error: code } for the phone to branch on.
liveSessionRoutes.post("/cloud-obs/commands", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const parsed = cloudObsCommandSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_command" }, 400);
  const result = await runCloudObsCommand(user.id, parsed.data);
  if (result.ok) return c.json(result.body);
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "rate_limited" }, 429);
    case "no_instance":
      return c.json({ error: "no_instance" }, 404);
    case "not_running":
      return c.json({ error: "not_running" }, 409);
    case "unknown_scene":
      return c.json({ error: "unknown_scene" }, 422);
    case "obs_refused":
      return c.json({ error: "obs_refused" }, 502);
    case "obs_unreachable":
      return c.json({ error: "obs_unreachable" }, 502);
    case "failed":
      return c.json({ error: "failed" }, 500);
  }
});

liveSessionRoutes.post("/sessions", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const tooOld = refuseOldClient(c, ANDROID_APP_PRODUCT, env.LIVE_MIN_APP_VERSION, APP_UPDATE_MESSAGE);
  if (tooOld) return tooOld;
  const parsed = createLiveSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const latency = parsed.error.issues.some((issue) => issue.path[0] === "latency_ms");
    return c.json({ error: latency ? LATENCY_MS_ERROR : "Invalid body" }, 400);
  }

  const result = await createLiveSession({
    userId: user.id,
    streamKeyId: parsed.data.stream_key_id,
    ip: clientIp(c),
    region: parsed.data.region,
    latencyMs: parsed.data.latency_ms,
  });
  if (result.ok) return c.json(result.session, 201);
  switch (result.reason) {
    case "unavailable":
      return c.json({ error: "Live streaming is not available right now" }, 503);
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "invalid_key":
      return c.json({ error: "Invalid stream key", code: "invalid_key" }, 403);
    case "no_key":
      return c.json({ error: "No ingest key on this account", code: "no_key" }, 422);
    case "key_required":
      return c.json({ error: "Pick an ingest key", code: "key_required" }, 422);
    case "failed":
      return c.json({ error: "Could not start the session" }, 500);
  }
});

liveSessionRoutes.post("/sessions/:session_id/end", supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const wireId = parseWireId(c.req.param("session_id"));
  if (!wireId) return c.json(SESSION_NOT_FOUND, 404);
  if (!(await endLiveSession(user.id, wireId))) return c.json(SESSION_NOT_FOUND, 404);
  return c.body(null, 204);
});

// Extends the session in place (same id and secret) to now plus the
// lifetime. Every session that can't be renewed gets the same 404.
liveSessionRoutes.post("/sessions/:session_id/renew", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const wireId = parseWireId(c.req.param("session_id"));
  if (!wireId) return c.json(SESSION_NOT_FOUND, 404);

  const result = await renewLiveSession(user.id, wireId);
  if (result.ok) return c.json(result.session);
  switch (result.reason) {
    case "rate_limited":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    case "not_found":
      return c.json(SESSION_NOT_FOUND, 404);
    case "failed":
      return c.json({ error: "Could not renew the session" }, 500);
  }
});
