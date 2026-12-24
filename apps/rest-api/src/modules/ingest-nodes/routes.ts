import { type Context, Hono } from "hono";
import { parseUuid } from "@/lib/node-schemas";
import { ingestNodeAuth } from "@/middleware/ingest-node-auth";
import { claimIngestNode, type ClaimFailure } from "@/modules/ingest-nodes/claim";
import { lookupLiveSession } from "@/modules/ingest-nodes/live-sessions";
import type { NodeLookupResult } from "@/modules/ingest-nodes/lookup-limits";
import { updateIngestNodeMe } from "@/modules/ingest-nodes/me";
import { lookupPluginSession } from "@/modules/ingest-nodes/plugin-sessions";
import { type PrivacySceneResult, switchToPrivacyScene } from "@/modules/ingest-nodes/privacy-scene";
import {
  claimIngestNodeSchema,
  endIngestSessionSchema,
  ingestSessionStatsSchema,
  openIngestSessionSchema,
  patchIngestNodeMeSchema,
  privacySceneSchema,
  srtPassphraseSchema,
} from "@/modules/ingest-nodes/schemas";
import { storeSessionStats } from "@/modules/ingest-nodes/session-stats";
import {
  checkSession,
  endOpenSessions,
  endSession,
  lookupSrtPassphrase,
  openSession,
} from "@/modules/ingest-nodes/sessions";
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
/** The node ends a stream on this answer only; after any other failure the stream goes on. */
const REVOKED = { error: "Session not found", revoked: true };
/** The code tells an older node that the key was refused, and not that we're busy. */
const TOO_MANY_INVALID_KEYS = { error: "Too many invalid stream keys", code: "key_miss_limit" };

/** The node stops on a 4xx and tries again after a 5xx, for 30 seconds. */
const PRIVACY_SCENE_STATUS = {
  not_found: 404,
  obs_not_running: 409,
  unknown_scene: 422,
  failed: 500,
  obs_unreachable: 502,
  node_error: 502,
  node_busy: 503,
  node_timeout: 504,
  obs_timeout: 504,
} as const satisfies Record<Exclude<PrivacySceneResult, "ok">, number>;

declare module "hono" {
  interface ContextVariableMap {
    /** When a call to one of these routes came in. */
    ingestRequestedAt: Date;
  }
}

export const ingestNodeRoutes = new Hono();

// Before the node's key is looked up: calls that waited for the database
// together still know which one came first.
ingestNodeRoutes.use(async (c, next) => {
  c.set("ingestRequestedAt", new Date());
  await next();
});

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
    return c.json(
      { error: "Send tailscale_ip, a Tailscale IPv4 address (100.64.0.0/10), or ingest_version, an image tag" },
      400,
    );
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

// Sent once when the node starts, for sessions its previous run left open.
ingestNodeRoutes.post("/me/sessions/end-open", ingestNodeAuth(), async (c) => {
  return c.json({ ended: await endOpenSessions(c.var.ingestNodeId, c.var.ingestRequestedAt) });
});

// Sessions the calling node opens, ends and reports stats for. The node never
// names the user: it comes from the stream key, the live session or the session
// row.
ingestNodeRoutes.post("/sessions", ingestNodeAuth(), async (c) => {
  const parsed = openIngestSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await openSession(c.var.ingestNodeId, parsed.data, {
    requestedAt: c.var.ingestRequestedAt,
    signal: c.req.raw.signal,
  });
  if (result.ok) return c.json(result.session, 201);
  switch (result.reason) {
    case "rate_limited":
      return c.json(TOO_MANY_INVALID_KEYS, 429);
    case "invalid_key":
      return c.json({ error: "Invalid stream key" }, 403);
    case "failed":
      return c.json({ error: "Could not open the session" }, 500);
  }
});

// Asked for before the SRT handshake ends. The node reads 403 and 429 as a
// refused key, so only a refused key gets one.
ingestNodeRoutes.post("/srt-passphrase", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = srtPassphraseSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await lookupSrtPassphrase(c.var.ingestNodeId, parsed.data.stream_key);
  if (result.ok) return c.json({ srt_passphrase: result.srt_passphrase });
  switch (result.reason) {
    case "rate_limited":
      return c.json(TOO_MANY_INVALID_KEYS, 429);
    case "invalid_key":
      return c.json({ error: "Invalid stream key" }, 403);
    case "failed":
      return c.json({ error: "Could not look up the stream key" }, 500);
  }
});

// The node's check of a running session.
ingestNodeRoutes.get("/sessions/:id", ingestNodeAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseUuid(c.req.param("id"));
  if (!id) return c.json({ error: "Session not found" }, 404);
  const result = await checkSession(c.var.ingestNodeId, id);
  if (result.ok) return c.json({ output_keys: result.output_keys, srt_passphrase: result.srt_passphrase });
  switch (result.reason) {
    case "revoked":
      return c.json(REVOKED, 404);
    case "too_many_requests":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many requests" }, 429);
    case "failed":
      return c.json({ error: "Could not check the session" }, 500);
  }
});

// A phone's live session and an OBS plugin's session, by the wire id in the
// first packet. The answer holds the session's secret and is never logged.
ingestNodeRoutes.get("/live-sessions/:session_id", ingestNodeAuth(), async (c) =>
  answerLookup(c, await lookupLiveSession(c.var.ingestNodeId, parseWireId(c.req.param("session_id")))),
);
ingestNodeRoutes.get("/plugin-sessions/:session_id", ingestNodeAuth(), async (c) =>
  answerLookup(c, await lookupPluginSession(c.var.ingestNodeId, parseWireId(c.req.param("session_id")))),
);

function answerLookup(c: Context, result: NodeLookupResult<object>) {
  c.header("Cache-Control", "no-store");
  if (result.ok) return c.json(result.session);
  switch (result.reason) {
    case "revoked":
      return c.json(REVOKED, 404);
    case "too_many_requests":
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: "Too many requests" }, 429);
    case "failed":
      return c.json({ error: "Could not look up the session" }, 500);
  }
}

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

// The phone's privacy button, when the phone can't reach its Cloud OBS itself.
ingestNodeRoutes.post("/sessions/:id/privacy-scene", ingestNodeAuth(), async (c) => {
  const id = parseUuid(c.req.param("id"));
  if (!id) return c.json({ error: "Session not found" }, 404);
  const parsed = privacySceneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const result = await switchToPrivacyScene(c.var.ingestNodeId, id, parsed.data.scene_uuid);
  if (result === "ok") return c.json({ ok: true });
  return c.json({ error: result }, PRIVACY_SCENE_STATUS[result]);
});

ingestNodeRoutes.post("/session-stats", ingestNodeAuth(), async (c) => {
  const parsed = ingestSessionStatsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(INVALID_BODY, 400);
  const inserted = await storeSessionStats(c.var.ingestNodeId, parsed.data.rows);
  if (inserted === null) return c.json({ error: "Could not store the stats" }, 500);
  return c.json({ ok: true, inserted }, 202);
});
