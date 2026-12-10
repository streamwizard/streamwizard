import { beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";

// POST /api/live/ingest-sessions/reset-latency (SWIRL-426), against an
// in-memory ingest_sessions table and a stand-in for ws-server.

const userId = (n: number) => `0e0e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = (n: number) => `5e550000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = { id: string; user_id: string; ended_at: string | null };
let rows: Row[];
let listError: string | null;
/** Session ids ws-server was asked to reset. */
let resetCalls: string[];
/** ws-server's answer per session id; ok when absent. */
let wsStatus: Map<string, number>;

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({
  env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: "ws://ws.test", LIVE_LATENCY_MS: 2000, LIVE_MAX_LATENCY_MS: 5000, LIVE_SESSION_LIFETIME_S: 86400 },
}));
// Spread the real exports: bun shares module mocks across test files.
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  listOpenIngestSessionIdsForUser: async (_c: unknown, user: string) =>
    listError
      ? { data: null, error: { code: listError } }
      : { data: rows.filter((r) => r.user_id === user && r.ended_at === null).map(({ id }) => ({ id })), error: null },
}));
const realWsClient = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realWsClient,
  resetIngestLatencyOnWs: async (id: string) => {
    resetCalls.push(id);
    const status = wsStatus.get(id);
    return status === undefined ? { ok: true } : { ok: false, reason: "status", status };
  },
}));

let app: Hono;
let resetLimits: () => void;

beforeAll(async () => {
  const { liveSessionRoutes } = await import("@/modules/live-sessions/routes");
  ({ resetLatencyResetLimits: resetLimits } = await import("./reset-latency"));
  app = new Hono();
  // Stands in for supabaseMiddleware(): Bearer `user-<n>` signs in as userId(n).
  app.use("/api/live/*", async (c, next) => {
    const n = c.req.header("Authorization")?.match(/^Bearer user-(\d+)$/)?.[1];
    c.set("supabase", {
      auth: {
        getUser: async () =>
          n ? { data: { user: { id: userId(Number(n)) } }, error: null } : { data: { user: null }, error: { status: 401, code: "bad_jwt" } },
      },
    } as never);
    await next();
  });
  app.route("/api/live", liveSessionRoutes);
});

beforeEach(() => {
  rows = [];
  listError = null;
  resetCalls = [];
  wsStatus = new Map();
  resetLimits();
});

const reset = (user?: number) =>
  app.request("/api/live/ingest-sessions/reset-latency", {
    method: "POST",
    headers: user === undefined ? {} : { Authorization: `Bearer user-${user}` },
  });

describe("POST /api/live/ingest-sessions/reset-latency", () => {
  it("asks for the caller's open sessions by the caller's id and resets those", async () => {
    rows = [
      { id: sessionId(1), user_id: userId(1), ended_at: null },
      { id: sessionId(2), user_id: userId(1), ended_at: "2026-12-10T10:00:00Z" },
      { id: sessionId(3), user_id: userId(2), ended_at: null },
    ];
    const res = await reset(1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reset: 1 });
    expect(resetCalls).toEqual([sessionId(1)]);
  });

  it("counts only the sessions whose node got it", async () => {
    rows = [
      { id: sessionId(1), user_id: userId(1), ended_at: null },
      { id: sessionId(2), user_id: userId(1), ended_at: null },
    ];
    wsStatus.set(sessionId(2), 503);
    expect(await (await reset(1)).json()).toEqual({ reset: 1 });
  });

  it("is a 404 without an open session and a 503 when no node got it", async () => {
    expect((await reset(1)).status).toBe(404);
    rows = [{ id: sessionId(1), user_id: userId(1), ended_at: null }];
    wsStatus.set(sessionId(1), 503);
    expect((await reset(1)).status).toBe(503);
  });

  it("needs a signed-in user", async () => {
    expect((await reset()).status).toBe(401);
    expect(resetCalls).toEqual([]);
  });

  it("a failed read is a 500", async () => {
    listError = "08006";
    expect((await reset(1)).status).toBe(500);
  });

  it("is limited to 10 a minute per user", async () => {
    rows = [{ id: sessionId(1), user_id: userId(1), ended_at: null }];
    for (let i = 0; i < 10; i++) expect((await reset(1)).status).toBe(200);
    const limited = await reset(1);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).not.toBeNull();
    expect((await reset(2)).status).toBe(404);
  });
});
