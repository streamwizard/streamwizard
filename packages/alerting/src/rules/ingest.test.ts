import { describe, expect, mock, test } from "bun:test";
import type { EnvContext } from "../types";

// Feed one pivoted influx row through the real queryLatestHostSystemFields
// mapper, so the test fails if a field is missing from its allowlist.
let row: Record<string, unknown> = {};
// Variable specifier: tsc must not pull metrics source into this package's rootDir.
const clientPath = import.meta.resolve("@repo/metrics").replace(/index\.ts$/, "query-client.ts");
const realClient = await import(clientPath);
mock.module(clientPath, () => ({
  ...realClient,
  runFluxQuery: async (_q: string, map: (r: Record<string, unknown>) => unknown) => [map(row)],
}));

const { ingestRules } = await import("./ingest");
const rule = ingestRules({}).find((r) => r.id === "ingest.ws_broadcast_down")!;
const ctx = {} as EnvContext;

describe("ingest.ws_broadcast_down", () => {
  test("fires when ws_broadcast_connected is 0", async () => {
    row = { node_id: "n1", _time: "t", ws_broadcast_connected: 0 };
    const breaches = await rule.evaluate(ctx);
    expect(breaches).toHaveLength(1);
    expect(breaches[0]!.entityId).toBe("n1");
  });

  test("quiet when ws_broadcast_connected is 1", async () => {
    row = { node_id: "n1", _time: "t", ws_broadcast_connected: 1 };
    expect(await rule.evaluate(ctx)).toEqual([]);
  });
});
