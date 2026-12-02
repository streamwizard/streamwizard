import { describe, expect, mock, test } from "bun:test";
import type { HostSystemLatest, HostSystemSums, LastWriteByTag } from "@repo/metrics";
import type { EnvContext, Registry } from "../types";

// SWIRL-151: the Rust ingest's alerts. ingest-control writes host_system only
// while the ingest's /health answers ok, with the ingest's clock and counter
// fields in it (ingest-server apps/ingest-control/src/services/media-health.ts).
let latest: HostSystemLatest[] = [];
let sums: HostSystemSums[] = [];
let lastWrites: LastWriteByTag[] = [];
// Keep every other export real: bun's module mocks are process-wide.
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  queryLatestHostSystemFields: async () => latest,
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
const host = (fields: Record<string, number>): HostSystemLatest[] => [{ nodeId: NODE, time: NOW.toISOString(), fields }];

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
    latest = host({ ingest_clock_drift_ppm_max: 987 });
    expect((await drift.evaluate(ctx)).map((x) => x.severity)).toEqual(["crit"]);
    latest = host({ ingest_clock_drift_ppm_max: 300 });
    expect((await drift.evaluate(ctx)).map((x) => x.severity)).toEqual(["warn"]);
    latest = host({ ingest_clock_drift_ppm_max: 40 });
    expect(await drift.evaluate(ctx)).toEqual([]);
    // ingest-media in Python, or no phone session: no field, no alert.
    latest = host({ cpu_pct: 10 });
    expect(await drift.evaluate(ctx)).toEqual([]);
  });

  test("clock error: warn over 100 ms, crit over 500 ms", async () => {
    const error = rule("ingest.clock_error");
    latest = host({ ingest_clock_error_ms_max: 114.9 });
    const [b] = await error.evaluate(ctx);
    expect([b?.severity, b?.value]).toEqual(["warn", 114.9]);
    latest = host({ ingest_clock_error_ms_max: 640 });
    expect((await error.evaluate(ctx)).map((x) => x.severity)).toEqual(["crit"]);
    latest = host({ ingest_clock_error_ms_max: 3 });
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
