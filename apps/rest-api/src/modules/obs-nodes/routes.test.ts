import { describe, expect, mock, test } from "bun:test";
import type { Hono } from "hono";

mock.module("@/env", () => ({ env: {} }));

const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
const { obsNodeRoutes } = await import("@/modules/obs-nodes/routes");

// Read from the routers themselves, so a route added later is covered too.
function endpoints(routes: Hono): string[] {
  const found = routes.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
  return [...new Set(found)];
}

const ID = "3f2b8c1d-9a47-4e0e-8f5b-6c1d2e3f4a5b";

describe.each([
  ["obs-nodes", obsNodeRoutes, 20],
  ["ingest-nodes", ingestNodeRoutes, 5],
] as const)("%s without a key", (_name, routes, atLeast) => {
  const needKey = endpoints(routes).filter((endpoint) => endpoint !== "POST /claim");

  test("the list has every route", () => {
    expect(endpoints(routes)).toContain("POST /claim");
    expect(needKey.length).toBeGreaterThanOrEqual(atLeast);
  });

  test.each(needKey)("%s answers 401", async (endpoint) => {
    const [method, path] = endpoint.split(" ") as [string, string];
    const res = await routes.request(path.replace(/:\w+/g, ID), {
      method,
      headers: { "Content-Type": "application/json" },
      ...(method === "GET" ? {} : { body: "{}" }),
    });
    expect(res.status).toBe(401);
  });
});
