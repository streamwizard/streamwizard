import { Hono } from "hono";
import { parseUuid } from "@/lib/node-schemas";
import { ingestNodeAuth } from "@/middleware/ingest-node-auth";
import { claimIngestNode, type ClaimFailure } from "@/modules/ingest-nodes/claim";
import { lookupLiveSession } from "@/modules/ingest-nodes/live-sessions";
import { updateIngestNodeMe } from "@/modules/ingest-nodes/me";
import { lookupPluginSession } from "@/modules/ingest-nodes/plugin-sessions";
import { switchToPrivacyScene, type PrivacySceneResult } from "@/modules/ingest-nodes/privacy-scene";
import {
  claimIngestNodeSchema,
  endIngestSessionSchema,
  ingestSessionStatsSchema,
  openIngestSessionSchema,
  patchIngestNodeMeSchema,
  privacySceneSchema,
  srtPassphraseLookupSchema,
} from "@/modules/ingest-nodes/schemas";
import { storeSessionStats } from "@/modules/ingest-nodes/session-stats";
import { checkSession, endOpenSessions, endSession, lookupSrtPassphrase, openSession } from "@/modules/ingest-nodes/sessions";
import { issueWsToken } from "@/modules/ingest-nodes/ws-token";
import { parseWireId } from "@/modules/live-sessions/credentials";

// /api/ingest-nodes: called by ingest-server. /claim is open (one-time token
// in the body); every other route authenticates with the node API key, which
// sets c.var.ingestNodeId. Each handler reads and parses the request, calls
// the domain code in this module with plain values, and shapes the response.

const CLAIM_FAILURES = {
  invalid_token: { status: 404, error: "Invalid claim token" },
  already_claimed: { status: 409, error: "This node has already been claimed" },
  expired: { status: 410, error: "Claim token has expired" },
} as const satisfies Record<ClaimFailure, { status: number; error: string }>;

const INVALID_BODY = { error: "Invalid body" };

// The node treats every 4xx as final and retries a 5xx for 30 s.
const PRIVACY_STATUS = {
  ok: 200,
  not_found: 404,
  obs_not_running: 409,
  unknown_scene: 422,
  failed: 500,
  obs_unreachable: 502,
  node_error: 502,
  node_busy: 503,
  node_timeout: 504,
  obs_timeout: 504,
} as const satisfies Record<PrivacySceneResult, number>;

export const ingestNodeRoutes = new Hono();

ingestNodeRoutes.post("/claim", async (c) => {
  // Parsed before anything else: a malformed body costs no lookup.
  const parsed = claimIngestNodeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid body: token is required" }, 400);
  }
  const result = await claimIngestNode(parsed.data);
  if (!result.ok) {
    const { status, error } = CLAIM_FAILURES[result.reason];
    return c.json({ error }, status);
  }
  return c.json(result.credentials);
});

ingestNodeRoutes.patch("/me", ingestNodeAuth(), async (c) => {
  const parsed = patchIngestNodeMeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Send tailscale_ip (an IPv4 address) or ingest_version (an image tag)" }, 400);
  }
  const result = await updateIngestNodeMe(c.var.ingestNodeId, parsed.data);
  if (!result.ok) return c.json({ error: "Could not update the node" }, 500);
  return c.json(result.node);
});

// A 60-second ws-server service token for the node's role=ingest-node socket.
ingestNodeRoutes.post("/me/ws-token", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const result = await issueWsToken(c.var.ingestNodeId);
  if (result.ok) return c.json({ token: result.token, ws_server_url: result.ws_server_url });
  if (result.reason === "unavailable") return c.json({ error: "No ws-server in this environment" }, 404);
  return c.json({ error: "Node not found" }, 404);
});

// Ends the rows this node left open (crash or restart); called once at start-up.
ingestNodeRoutes.post("/me/sessions/end-open", ingestNodeAuth(), async (c) => {
  const result = await endOpenSessions(c.var.ingestNodeId);
  if (!result.ok) return c.json({ error: "Could not end the open sessions" }, 500);
  return c.json({ ended: result.ended });
});

// Sessions the calling node opens, ends and reports stats for. The node never
// names the user: it comes from the stream key or the session row.
ingestNodeRoutes.post("/sessions", ingestNodeAuth(), async (c) => {
  const parsed = openIngestSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await openSession(c.var.ingestNodeId, parsed.data);
  if (result.ok) return c.json(result.session, 201);
  switch (result.reason) {
    case "rate_limited":
      // The code tells ingest-control this is a refused key, not a busy rest-api or proxy.
      return c.json({ error: "Too many invalid stream keys", code: "key_miss_limit" }, 429);
    case "invalid_key":
      return c.json({ error: "Invalid stream key" }, 403);
    case "failed":
      return c.json({ error: "Could not open the session" }, 500);
  }
});

// A stream key's SRT passphrase (SWIRL-502), before the SRT handshake ends.
// The same 403 and 429 as the open, in the same miss limit. Carries a
// secret: never cached, never logged.
ingestNodeRoutes.post("/srt-passphrase", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = srtPassphraseLookupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await lookupSrtPassphrase(c.var.ingestNodeId, parsed.data.stream_key);
  if (result.ok) return c.json({ srt_passphrase: result.srt_passphrase });
  switch (result.reason) {
    case "rate_limited":
      return c.json({ error: "Too many invalid stream keys", code: "key_miss_limit" }, 429);
    case "invalid_key":
      return c.json({ error: "Invalid stream key" }, 403);
    case "failed":
      return c.json({ error: "Could not look up the stream key" }, 500);
  }
});

ingestNodeRoutes.post("/sessions/:id/end", ingestNodeAuth(), async (c) => {
  const id = parseUuid(c.req.param("id"));
  if (!id) return c.json({ error: "Session not found" }, 404);
  const parsed = endIngestSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  if (!(await endSession(c.var.ingestNodeId, id, parsed.data.last_bitrate_kbps, parsed.data.reason))) {
    return c.json({ error: "Session not found" }, 404);
  }
  return c.json({ ok: true });
});

// The privacy button's backup path (SWIRL-441): switch the session owner's
// cloud OBS to the scene the phone sent. Also for a session that ended up to
// 60 s ago (privacy-scene.ts).
ingestNodeRoutes.post("/sessions/:id/privacy-scene", ingestNodeAuth(), async (c) => {
  const id = parseUuid(c.req.param("id"));
  if (!id) return c.json({ error: "Session not found" }, 404);
  const parsed = privacySceneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await switchToPrivacyScene(c.var.ingestNodeId, id, parsed.data.scene_uuid);
  if (result === "ok") return c.json({ ok: true });
  return c.json({ error: result }, PRIVACY_STATUS[result]);
});

// The node re-checks an open SRT/SRTLA session while it relays (SWIRL-457):
// 404 once it ended, its key was rotated or turned off or the plan is gone,
// and the node drops the stream. Carries output keys: never cached, never logged.
ingestNodeRoutes.get("/sessions/:id", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const result = await checkSession(c.var.ingestNodeId, parseUuid(c.req.param("id")));
  if (result.ok) return c.json({ output_keys: result.output_keys, srt_passphrase: result.srt_passphrase });
  switch (result.reason) {
    case "too_many_requests":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many requests" }, 429);
    case "not_found":
      // "revoked" tells a real revoke from any other 404 (older rest-api, proxy).
      return c.json({ error: "Session not found", revoked: true }, 404);
    case "failed":
      return c.json({ error: "Could not look up the session" }, 500);
  }
});

ingestNodeRoutes.post("/session-stats", ingestNodeAuth(), async (c) => {
  const parsed = ingestSessionStatsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const inserted = await storeSessionStats(c.var.ingestNodeId, parsed.data.rows);
  if (inserted === null) return c.json({ error: "Could not store the stats" }, 500);
  return c.json({ ok: true, inserted }, 202);
});

// A StreamWizard Live session, by the wire id in the phone's first packet:
// the secret both ends derive their keys from, the owner and the output
// keys. The response carries a secret: never cached, never logged. Two 429s,
// told apart by their body: over the node's request rate, and a miss over the
// node's miss limit (live-sessions.ts). The node reads status and Retry-After.
ingestNodeRoutes.get("/live-sessions/:session_id", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const result = await lookupLiveSession(c.var.ingestNodeId, parseWireId(c.req.param("session_id")));
  if (result.ok) return c.json(result.session);
  switch (result.reason) {
    case "too_many_requests":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many requests" }, 429);
    case "too_many_misses":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many unknown sessions" }, 429);
    case "not_found":
      return c.json({ error: "Session not found" }, 404);
    case "failed":
      return c.json({ error: "Could not look up the session" }, 500);
  }
});

// An OBS plugin session, by the wire id in the plugin's first packet: the
// secret both ends derive their keys from, the owner, the plugin instance and
// the account's output keys. Same answers as the live-session lookup above,
// with its own limits (plugin-sessions.ts). Carries a secret: never cached,
// never logged.
ingestNodeRoutes.get("/plugin-sessions/:session_id", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const result = await lookupPluginSession(c.var.ingestNodeId, parseWireId(c.req.param("session_id")));
  if (result.ok) return c.json(result.session);
  switch (result.reason) {
    case "too_many_requests":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many requests" }, 429);
    case "too_many_misses":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many unknown sessions" }, 429);
    case "not_found":
      return c.json({ error: "Session not found" }, 404);
    case "failed":
      return c.json({ error: "Could not look up the session" }, 500);
  }
});
