import { describe, expect, mock, test } from "bun:test";
import type { HostSystemSums, LastWriteByTag } from "@repo/metrics";
import type { EnvContext, Registry } from "../types";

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

// SWIRL-151/424: the Rust ingest's alerts. ws-server writes host_system from
// the node's node_health frame, sent only while the ingest is healthy.
let sums: HostSystemSums[] = [];
let lastWrites: LastWriteByTag[] = [];
// Keep every other export real: bun's module mocks are process-wide.
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  queryHostSystemFieldSums: async () => sums,
  queryLastWriteByTag: async () => lastWrites,
}));

const { ingestRules } = await import("./ingest");

const NOW = new Date("2026-12-02T03:00:00Z");
const NODE = "11111111-1111-4111-8111-111111111111";
const ctx = {
  env: "prod",
  now: NOW,
  supabase: {},
  registry: {
    ingestNodes: [{ id: NODE, name: "ingest-1", status: "linked", maintenance: false, createdAt: "" }],
    liveIngestSessions: [],
  } as Partial<Registry>,
  probeResults: new Map(),
} as unknown as EnvContext;

const rule = (id: string) => ingestRules({}).find((r) => r.id === id)!;
const host = (fields: Record<string, number>) => {
  row = { node_id: NODE, _time: NOW.toISOString(), ...fields };
};

describe("ingest.ws_broadcast_down", () => {
  test("fires when ws_broadcast_connected is 0", async () => {
    host({ ws_broadcast_connected: 0 });
    const breaches = await rule("ingest.ws_broadcast_down").evaluate(ctx);
    expect(breaches).toHaveLength(1);
    expect(breaches[0]!.entityId).toBe(NODE);
  });

  test("quiet when ws_broadcast_connected is 1", async () => {
    host({ ws_broadcast_connected: 1 });
    expect(await rule("ingest.ws_broadcast_down").evaluate(ctx)).toEqual([]);
  });
});

describe("Rust ingest (SWIRL-151)", () => {
  test("a stopped or hung ingest: no host_system writes, node_silent fires", async () => {
    lastWrites = [{ tagValue: NODE, lastSeen: new Date(NOW.getTime() - 20_000).toISOString() }];
    expect(await rule("ingest.node_silent").evaluate(ctx)).toEqual([]);
    // The sampler skipped its writes since the ingest stopped answering.
    lastWrites = [{ tagValue: NODE, lastSeen: new Date(NOW.getTime() - 60_000).toISOString() }];
    const b = await rule("ingest.node_silent").evaluate(ctx);
    expect(b.map((x) => [x.entityId, x.severity])).toEqual([[NODE, "crit"]]);
  });

  test("clock drift: a forced clock fault (987 ppm) is crit", async () => {
    const drift = rule("ingest.clock_drift");
    host({ ingest_clock_drift_ppm_max: 987 });
    expect((await drift.evaluate(ctx)).map((x) => x.severity)).toEqual(["crit"]);
    host({ ingest_clock_drift_ppm_max: 300 });
    expect((await drift.evaluate(ctx)).map((x) => x.severity)).toEqual(["warn"]);
    host({ ingest_clock_drift_ppm_max: 40 });
    expect(await drift.evaluate(ctx)).toEqual([]);
    // ingest-media in Python, or no phone session: no field, no alert.
    host({ cpu_pct: 10 });
    expect(await drift.evaluate(ctx)).toEqual([]);
  });

  test("clock error: warn over 100 ms, crit over 500 ms", async () => {
    const error = rule("ingest.clock_error");
    host({ ingest_clock_error_ms_max: 114.9 });
    const [b] = await error.evaluate(ctx);
    expect([b?.severity, b?.value]).toEqual(["warn", 114.9]);
    host({ ingest_clock_error_ms_max: 640 });
    expect((await error.evaluate(ctx)).map((x) => x.severity)).toEqual(["crit"]);
    host({ ingest_clock_error_ms_max: 3 });
    expect(await error.evaluate(ctx)).toEqual([]);
  });

  test("sessions refused because full: warn over 20 in 5 min", async () => {
    const full = rule("ingest.sessions_refused_full");
    // One refused session (the ingest counts each id once) does not warn.
    sums = [{ nodeId: NODE, sums: { ingest_sessions_refused_full: 1 } }];
    expect(await full.evaluate(ctx)).toEqual([]);
    sums = [{ nodeId: NODE, sums: { ingest_sessions_refused_full: 20 } }];
    expect(await full.evaluate(ctx)).toEqual([]);
    sums = [{ nodeId: NODE, sums: { ingest_sessions_refused_full: 21 } }];
    const [b] = await full.evaluate(ctx);
    expect([b?.entityId, b?.severity, b?.value]).toEqual([NODE, "warn", 21]);
  });

  test("lookup failures: warn over 5, crit over 30 in 5 min", async () => {
    const failures = rule("ingest.lookup_failures");
    sums = [{ nodeId: NODE, sums: { ingest_lookup_failures: 5 } }];
    expect(await failures.evaluate(ctx)).toEqual([]);
    sums = [{ nodeId: NODE, sums: { ingest_lookup_failures: 6 } }];
    expect((await failures.evaluate(ctx)).map((x) => x.severity)).toEqual(["warn"]);
    sums = [{ nodeId: NODE, sums: { ingest_lookup_failures: 31 } }];
    expect((await failures.evaluate(ctx)).map((x) => x.severity)).toEqual(["crit"]);
  });
});
