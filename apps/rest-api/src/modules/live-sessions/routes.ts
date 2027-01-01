import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { env } from "@/env";
import { supabaseAuth } from "@/middleware/auth";
import { clientIp } from "@/middleware/security/client-ip";
import { trackLiveFailures } from "@/modules/live-sessions/api-errors";
import { ANDROID_APP_PRODUCT, updateRequired } from "@/modules/live-sessions/client-version";
import { getCloudObsState, startCloudObs } from "@/modules/live-sessions/cloud-obs";
import { openCloudObsSession } from "@/modules/live-sessions/cloud-obs-session";
import { parseWireId } from "@/modules/live-sessions/credentials";
import { listLiveRegions } from "@/modules/live-sessions/regions";
import { resetLiveLatency } from "@/modules/live-sessions/reset-latency";
import { createLiveSessionSchema, LATENCY_MAX_MS_ERROR, LATENCY_MS_ERROR } from "@/modules/live-sessions/schemas";
import { createLiveSession, endLiveSession, listLiveKeys, renewLiveSession } from "@/modules/live-sessions/sessions";

// /api/live: the StreamWizard Live phone app (mobile/android, package net),
// signed in with the user's access token, plus "Reset delay" on the dashboard.
// The account comes from the token, never from the request. Mounted after the
// "/api/*" CORS and Supabase middleware in app.ts.
//
// Phones keep an old version of the app for a long time: fields and codes can be
// added here, not renamed or removed.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };
const SESSION_NOT_FOUND = { error: "Session not found" };
const PLAN_REQUIRED = { error: "Your Cloud OBS plan isn't active.", code: "plan_required" };

type Refusal = readonly [body: Record<string, string>, status: ContentfulStatusCode];
const TOO_MANY: Refusal = [{ error: "Too many attempts. Try again later." }, 429];

/** Answers a refusal of the domain with what `answers` says for its reason. */
function refuse<Reason extends string>(
  c: Context,
  refusal: { reason: Reason; retryAfterSeconds?: number },
  answers: Record<Reason, Refusal>,
): Response {
  c.set("liveFailReason", refusal.reason);
  if (refusal.retryAfterSeconds !== undefined) c.header("Retry-After", String(refusal.retryAfterSeconds));
  const [body, status] = answers[refusal.reason];
  return c.json(body, status);
}

/** Answers hold secrets and what is true right now, so none is kept, a refused sign-in included. */
const neverCached: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
};

export const liveSessionRoutes = new Hono();
liveSessionRoutes.use("*", neverCached);

// The regions the streamer can pick, each with an address to ping.
liveSessionRoutes.get("/regions", trackLiveFailures("regions"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await listLiveRegions(user.id);
  if (result.ok) return c.json(result.list);
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    no_access: [{ error: "This account has no access to StreamWizard Live" }, 403],
    failed: [{ error: "Could not list the regions" }, 500],
  });
});

// The stream keys the streamer can pick: id and name.
liveSessionRoutes.get("/keys", trackLiveFailures("keys"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await listLiveKeys(user.id);
  if (result.ok) return c.json({ keys: result.keys });
  return refuse(c, result, { rate_limited: TOO_MANY, failed: [{ error: "Could not list the keys" }, 500] });
});

liveSessionRoutes.post("/sessions", trackLiveFailures("create"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const tooOld = updateRequired(c.req.header("User-Agent"), ANDROID_APP_PRODUCT, env.LIVE_MIN_APP_VERSION);
  if (tooOld) return c.json(tooOld, 426);
  const { data: body, error } = createLiveSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (error) {
    const wrong = new Set(error.issues.map((issue) => issue.path[0]));
    if (wrong.has("latency_ms")) return c.json({ error: LATENCY_MS_ERROR }, 400);
    return c.json({ error: wrong.has("latency_max_ms") ? LATENCY_MAX_MS_ERROR : "Invalid body" }, 400);
  }
  const result = await createLiveSession({
    userId: user.id,
    streamKeyId: body.stream_key_id,
    ip: clientIp(c),
    region: body.region,
    latencyMs: body.latency_ms,
    latencyMaxMs: body.latency_max_ms,
    streamId: body.stream_id,
    recovering: body.recovering,
  });
  if (result.ok) return c.json(result.session, 201);
  return refuse(c, result, {
    unavailable: [{ error: "Live streaming is not available right now" }, 503],
    rate_limited: TOO_MANY,
    invalid_key: [{ error: "Invalid stream key", code: "invalid_key" }, 403],
    no_key: [{ error: "No ingest key on this account", code: "no_key" }, 422],
    key_required: [{ error: "Pick an ingest key", code: "key_required" }, 422],
    // The app stops its recovery on this code.
    live_elsewhere: [{ error: "Another phone is live with this stream key", code: "live_elsewhere" }, 409],
    failed: [{ error: "Could not start the session" }, 500],
  });
});

// The same session, with the same secret, for one more lifetime.
liveSessionRoutes.post("/sessions/:session_id/renew", trackLiveFailures("renew"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const wireId = parseWireId(c.req.param("session_id"));
  if (!wireId) return c.json(SESSION_NOT_FOUND, 404);
  const result = await renewLiveSession(user.id, wireId);
  if (result.ok) return c.json(result.session);
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    not_found: [SESSION_NOT_FOUND, 404],
    failed: [{ error: "Could not renew the session" }, 500],
  });
});

liveSessionRoutes.post("/sessions/:session_id/end", trackLiveFailures("end"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const wireId = parseWireId(c.req.param("session_id"));
  if (!wireId) return c.json(SESSION_NOT_FOUND, 404);
  const result = await endLiveSession(user.id, wireId);
  if (result.ok) return c.body(null, 204);
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    not_found: [SESSION_NOT_FOUND, 404],
    failed: [{ error: "Could not end the session" }, 500],
  });
});

// Whether the account's Cloud OBS runs. The app asks again and again.
liveSessionRoutes.get("/cloud-obs", supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await getCloudObsState(user.id);
  if (result.ok) return c.json({ state: result.state });
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    failed: [{ error: "Could not read the Cloud OBS state" }, 500],
  });
});

// 202 when this call started it; 200 when it was running or starting already.
liveSessionRoutes.post("/cloud-obs/start", trackLiveFailures("cloud_obs_start"), supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await startCloudObs(user.id);
  if (result.ok) return c.json({ state: result.state }, result.accepted ? 202 : 200);
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    no_instance: [{ error: "No Cloud OBS on this account", code: "no_instance" }, 404],
    plan_required: [PLAN_REQUIRED, 403],
    stream_key_not_granted: [{ error: "Connect Twitch in StreamWizard first", code: "stream_key_not_granted" }, 409],
    not_configured: [{ error: "Starting Cloud OBS is not available right now", code: "not_configured" }, 503],
    failed: [{ error: "Could not start Cloud OBS", code: "failed" }, 503],
  });
});

// The address of a WebSocket to the account's running Cloud OBS, with a ticket
// that works once and for 30 seconds.
liveSessionRoutes.post("/cloud-obs/session", supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await openCloudObsSession(user.id);
  if (result.ok) return c.json({ wsUrl: result.wsUrl });
  return refuse(c, result, {
    rate_limited: [{ error: "rate_limited" }, 429],
    no_instance: [{ error: "no_instance" }, 404],
    not_running: [{ error: "not_running" }, 409],
    plan_required: [PLAN_REQUIRED, 403],
    not_configured: [{ error: "not_configured" }, 503],
    obs_unreachable: [{ error: "obs_unreachable" }, 502],
    failed: [{ error: "failed" }, 500],
  });
});

// "Reset delay" on the dashboard, for all of the user's running streams.
liveSessionRoutes.post("/ingest-sessions/reset-latency", supabaseAuth(), async (c) => {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await resetLiveLatency(user.id);
  if (result.ok) return c.json({ reset: result.reset });
  return refuse(c, result, {
    rate_limited: TOO_MANY,
    no_session: [{ error: "No running stream", code: "no_session" }, 404],
    unreachable: [{ error: "Could not reach the stream's server", code: "unreachable" }, 503],
    failed: [{ error: "Could not reset the delay", code: "failed" }, 500],
  });
});
