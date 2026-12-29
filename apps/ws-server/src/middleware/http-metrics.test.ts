import { beforeEach, expect, mock, test } from "bun:test";

let tracked: unknown[][] = [];
mock.module("@repo/metrics", () => ({ trackHttpRequest: (...args: unknown[]) => tracked.push(args) }));
const { withHttpMetrics } = await import("./http-metrics");

const request = (path: string, status: number | undefined, method = "POST") =>
  withHttpMetrics(new Request(`http://ws.local${path}`, { method }), async () => (status ? new Response(null, { status }) : undefined));

beforeEach(() => {
  tracked = [];
});

test("counts a request with its route, status and time", async () => {
  const res = await request("/internal/broadcast", 503);
  expect(res?.status).toBe(503);
  expect(tracked).toEqual([["POST", "/internal/broadcast", 503, expect.any(Number), "ws-server"]]);
});

test("keeps ids and unknown paths out of the route", async () => {
  await request("/internal/ingest-sessions", 200);
  await request("/internal/ingest-sessions/abc/end", 200);
  await request("/internal/ingest-sessions/abc/reset-latency", 200);
  await request("/internal/ingest-nodes/abc/revoke", 200);
  await request("/wp-admin/x", 404);
  expect(tracked.map((t) => t[1])).toEqual([
    "/internal/ingest-sessions",
    "/internal/ingest-sessions/:id/end",
    "/internal/ingest-sessions/:id/reset-latency",
    "/internal/ingest-nodes/:id/revoke",
    "/*",
  ]);
});

test("a refused socket counts, an opened one and a health check don't", async () => {
  await request("/ws?token=secret", 401, "GET");
  await request("/ws?token=secret", undefined, "GET");
  await request("/health", 200, "GET");
  expect(tracked).toEqual([["GET", "/ws", 401, expect.any(Number), "ws-server"]]);
});

test("a handler that throws counts as a 500 and still throws", async () => {
  const boom = withHttpMetrics(new Request("http://ws.local/internal/revoke", { method: "POST" }), async () => {
    throw new Error("boom");
  });
  await expect(boom).rejects.toThrow("boom");
  expect(tracked.map((t) => t[2])).toEqual([500]);
});
