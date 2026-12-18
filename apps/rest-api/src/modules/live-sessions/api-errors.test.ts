import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import type { LiveApiError } from "@repo/metrics";

// SWIRL-498 B1: every failure branch of /api/live writes one live_api_error
// point with the route's reason code, and nothing else. The domain modules
// are mocked with a pass-through to the real ones (bun shares module mocks
// across test files), so only these tests see the canned results.

const USER = "4e440000-0000-4000-8000-0000000000e1";
const WIRE = "0123456789abcdef";

let points: LiveApiError[] = [];
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...realMetrics, trackLiveApiError: (e: LiveApiError) => points.push(e) }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: {} }));

type Canned = Record<string, unknown> | Error | undefined;
const canned: Record<string, Canned> = {};
const passThrough = <M extends Record<string, unknown>>(real: M, names: string[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        const value = canned[name];
        if (value instanceof Error) return Promise.reject(value);
        return value !== undefined ? Promise.resolve(value) : (real[name] as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  );
const realRegions = await import("@/modules/live-sessions/regions");
mock.module("@/modules/live-sessions/regions", () => ({ ...realRegions, ...passThrough(realRegions, ["listLiveRegions"]) }));
const realSessions = await import("@/modules/live-sessions/sessions");
mock.module("@/modules/live-sessions/sessions", () => ({
  ...realSessions,
  ...passThrough(realSessions, ["listLiveKeys", "createLiveSession", "renewLiveSession", "endLiveSession"]),
}));
const realCloudObs = await import("@/modules/live-sessions/cloud-obs");
mock.module("@/modules/live-sessions/cloud-obs", () => ({ ...realCloudObs, ...passThrough(realCloudObs, ["startCloudObs"]) }));
const realSubmit = await import("@/modules/live-diagnostics/submit");
mock.module("@/modules/live-diagnostics/submit", () => ({ ...realSubmit, ...passThrough(realSubmit, ["admitDiagnostics", "submitDiagnostics"]) }));

let app: Hono;
beforeAll(async () => {
  const { liveSessionRoutes } = await import("@/modules/live-sessions/routes");
  const { liveDiagnosticsRoutes } = await import("@/modules/live-diagnostics/routes");
  app = new Hono();
  app.use("/api/live/*", async (c, next) => {
    const signedIn = c.req.header("Authorization") === "Bearer user";
    c.set("supabase", {
      auth: { getUser: async () => (signedIn ? { data: { user: { id: USER } }, error: null } : { data: { user: null }, error: { status: 401 } }) },
    } as never);
    await next();
  });
  app.route("/api/live/diagnostics", liveDiagnosticsRoutes);
  app.route("/api/live", liveSessionRoutes);
});

afterEach(() => {
  points = [];
  for (const key of Object.keys(canned)) delete canned[key];
});

const call = (method: string, path: string, body?: unknown, signedIn = true) =>
  app.request(path, {
    method,
    headers: { ...(signedIn ? { Authorization: "Bearer user" } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("live_api_error per failure branch", () => {
  const cases: [string, string, string, Record<string, unknown>, string, string, number][] = [
    ["listLiveRegions", "GET", "/api/live/regions", { ok: false, reason: "no_access" }, "regions", "no_access", 403],
    ["listLiveRegions", "GET", "/api/live/regions", { ok: false, reason: "rate_limited", retryAfterSeconds: 5 }, "regions", "rate_limited", 429],
    ["listLiveKeys", "GET", "/api/live/keys", { ok: false, reason: "failed" }, "keys", "failed", 500],
    ["startCloudObs", "POST", "/api/live/cloud-obs/start", { ok: false, reason: "plan_required" }, "cloud_obs_start", "plan_required", 403],
    ["startCloudObs", "POST", "/api/live/cloud-obs/start", { ok: false, reason: "not_configured" }, "cloud_obs_start", "not_configured", 503],
    ["createLiveSession", "POST", "/api/live/sessions", { ok: false, reason: "invalid_key" }, "create", "invalid_key", 403],
    ["createLiveSession", "POST", "/api/live/sessions", { ok: false, reason: "unavailable" }, "create", "unavailable", 503],
    ["renewLiveSession", "POST", `/api/live/sessions/${WIRE}/renew`, { ok: false, reason: "not_found" }, "renew", "not_found", 404],
    ["admitDiagnostics", "POST", "/api/live/diagnostics", { ok: false, reason: "no_access" }, "diagnostics", "no_access", 403],
  ];

  for (const [fn, method, path, result, action, reason, status] of cases) {
    test(`${action}: ${reason} -> ${status}`, async () => {
      canned[fn] = result;
      const res = await call(method, path, method === "POST" ? {} : undefined);
      expect(res.status).toBe(status);
      expect(points).toEqual([{ userId: USER, action: action as LiveApiError["action"], reason, status }]);
    });
  }

  test("a diagnostics body the check refuses keeps its reason", async () => {
    canned.admitDiagnostics = { ok: true };
    canned.submitDiagnostics = { ok: false, reason: "secret", file: "app-log.txt.gz" };
    expect((await call("POST", "/api/live/diagnostics", {})).status).toBe(422);
    expect(points).toEqual([{ userId: USER, action: "diagnostics", reason: "secret", status: 422 }]);
  });

  test("failures without a reason code take one from the status", async () => {
    expect((await call("POST", "/api/live/sessions", { latency_ms: "x" })).status).toBe(400);
    expect((await call("POST", "/api/live/sessions/not-a-wire-id/renew")).status).toBe(404);
    canned.endLiveSession = false as never;
    expect((await call("POST", `/api/live/sessions/${WIRE}/end`)).status).toBe(404);
    expect(points.map((p) => [p.action, p.reason, p.status])).toEqual([
      ["create", "bad_request", 400],
      ["renew", "not_found", 404],
      ["end", "not_found", 404],
    ]);
  });

  test("success and signed-out calls write nothing; a point holds codes only", async () => {
    canned.listLiveKeys = { ok: true, keys: [] };
    expect((await call("GET", "/api/live/keys")).status).toBe(200);
    expect((await call("GET", "/api/live/keys", undefined, false)).status).toBe(401);
    expect(points).toEqual([]);
    canned.createLiveSession = { ok: false, reason: "failed" };
    await call("POST", "/api/live/sessions", { stream_key_id: "4e440000-0000-4000-8000-0000000000a1" });
    expect(Object.keys(points[0]!).sort()).toEqual(["action", "reason", "status", "userId"]);
    expect(JSON.stringify(points)).not.toContain("4e440000-0000-4000-8000-0000000000a1");
  });

  test("a handler that throws is a 500 with reason failed", async () => {
    canned.listLiveRegions = new Error("database down");
    expect((await call("GET", "/api/live/regions")).status).toBe(500);
    expect(points).toEqual([{ userId: USER, action: "regions", reason: "failed", status: 500 }]);
  });

  test("a diagnostics body over the cap is 413 too_large, declared or streamed", async () => {
    const { MAX_BODY_BYTES } = await import("@/modules/live-diagnostics/bundle");
    const declared = await app.request("/api/live/diagnostics", {
      method: "POST",
      headers: { Authorization: "Bearer user", "Content-Length": String(MAX_BODY_BYTES + 1) },
    });
    expect(declared.status).toBe(413);

    canned.admitDiagnostics = { ok: true };
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_BODY_BYTES) return controller.close();
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const streamed = await app.request("/api/live/diagnostics", {
      method: "POST",
      headers: { Authorization: "Bearer user", "content-type": "multipart/form-data; boundary=x" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(streamed.status).toBe(413);
    expect(points).toEqual([
      { userId: USER, action: "diagnostics", reason: "too_large", status: 413 },
      { userId: USER, action: "diagnostics", reason: "too_large", status: 413 },
    ]);
  });
});
