import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { AlertRule, EnvContext, Registry, RuleOverrides } from "../types";

// The rules that read an ingest node's health frames, through the real queries:
// a field that a query leaves out would keep its rule quiet for ever.

type Row = Record<string, string>;
let latest: Row[] = [];
let counted: Row[] = [];
let lastWrites: Row[] = [];
let sumQueries = 0;

// The queries live in another package, so its client is mocked by its path.
const clientPath = import.meta.resolve("@repo/metrics").replace(/index\.ts$/, "query-client.ts");
const realClient = await import(clientPath);
mock.module(clientPath, () => ({
  ...realClient,
  runFluxQuery: async (query: string, mapRow: (row: Row) => unknown) => {
    if (query.includes('name: "host_system_latest"')) return latest.map(mapRow);
    if (!query.includes('name: "host_system_sums"')) return lastWrites.map(mapRow);
    sumQueries++;
    return counted.map(mapRow);
  },
}));

const { ingestRules } = await import("./ingest");

const NODE = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-02T03:00:00Z");
/** A pass of the engine: the rules of one pass get the same context. */
const pass = () =>
  ({
    env: "prod",
    now: NOW,
    supabase: {},
    registry: {
      ingestNodes: [{ id: NODE, name: "ingest-1", status: "linked", maintenance: false, createdAt: "" }],
      liveIngestSessions: [],
    } as Partial<Registry>,
    probeResults: new Map(),
  }) as unknown as EnvContext;

const rule = (id: string, overrides: RuleOverrides = {}): AlertRule => ingestRules(overrides).find((r) => r.id === id)!;
/** What a rule says about the node now. */
async function verdict(id: string, overrides?: RuleOverrides): Promise<"quiet" | "warn" | "crit"> {
  const breaches = await rule(id, overrides).evaluate(pass());
  expect(breaches.map((breach) => breach.entityId)).toEqual(breaches.map(() => NODE));
  return breaches[0]?.severity ?? "quiet";
}

const host = (fields: Row) => void (latest = [{ node_id: NODE, _time: NOW.toISOString(), ...fields }]);
const counts = (field: string, sum: number) => void (counted = [{ node_id: NODE, _field: field, _value: String(sum) }]);

beforeEach(() => {
  latest = counted = lastWrites = [];
  sumQueries = 0;
});

test("ingest.node_silent fires once the node has sent no health for 45 seconds", async () => {
  const reported = (secondsAgo: number) => [{ node_id: NODE, _time: new Date(NOW.getTime() - secondsAgo * 1000).toISOString() }];
  lastWrites = reported(20);
  expect(await verdict("ingest.node_silent")).toBe("quiet");
  lastWrites = reported(60);
  expect(await verdict("ingest.node_silent")).toBe("crit");
});

describe("the clocks of a node's phones", () => {
  test.each([
    [40, "quiet"],
    [200, "quiet"],
    [300, "warn"],
    [987, "crit"],
  ] as const)("drifting %d ppm: %s", async (ppm, expected) => {
    host({ ingest_clock_drift_ppm_max: String(ppm) });
    expect(await verdict("ingest.clock_drift")).toBe(expected);
  });

  test.each([
    [3, "quiet"],
    [114.9, "warn"],
    [640, "crit"],
  ] as const)("%d ms behind: %s", async (ms, expected) => {
    host({ ingest_clock_error_ms_max: String(ms) });
    expect(await verdict("ingest.clock_error")).toBe(expected);
  });

  test.each([
    ["without a phone", { ingest_lookup_failures: "0" }],
    ["that sends no health", { cpu_pct: "10" }],
  ])("a node %s: quiet", async (_which, fields) => {
    host(fields);
    expect(await verdict("ingest.clock_drift")).toBe("quiet");
    expect(await verdict("ingest.clock_error")).toBe("quiet");
  });
});

describe("what a node counted in five minutes", () => {
  test.each([
    [1, "quiet"],
    [20, "quiet"],
    [21, "warn"],
  ] as const)("%d sessions refused because it is full: %s", async (refused, expected) => {
    counts("ingest_sessions_refused_full", refused);
    expect(await verdict("ingest.sessions_refused_full")).toBe(expected);
  });

  test.each([
    [5, "quiet"],
    [6, "warn"],
    [31, "crit"],
  ] as const)("%d session checks without an answer: %s", async (failed, expected) => {
    counts("ingest_lookup_failures", failed);
    expect(await verdict("ingest.lookup_failures")).toBe(expected);
  });

  test("an admin's own number counts here too", async () => {
    counts("ingest_lookup_failures", 6);
    expect(await verdict("ingest.lookup_failures", { "ingest.lookup_failures": { warn: 10 } })).toBe("quiet");
  });

  test("both rules of a pass share one query", async () => {
    const ctx = pass();
    counts("ingest_lookup_failures", 6);
    expect(await rule("ingest.sessions_refused_full").evaluate(ctx)).toEqual([]);
    expect(await rule("ingest.lookup_failures").evaluate(ctx)).toHaveLength(1);
    expect(sumQueries).toBe(1);
  });
});
