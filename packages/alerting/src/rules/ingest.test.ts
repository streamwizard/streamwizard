import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AlertState } from "@repo/supabase/queries/alerts/alerts";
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
const { computeTransitions } = await import("../state");

const NODE = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-02T03:00:00Z");
let maintenance = false;
let nicCapacityMbps: number | null = null;
/** A pass of the engine: the rules of one pass get the same context. */
const pass = (now = NOW) =>
  ({
    env: "prod",
    now,
    supabase: {},
    registry: {
      ingestNodes: [{ id: NODE, name: "ingest-1", status: "linked", maintenance, nicCapacityMbps, createdAt: "" }],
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
const counts = (field: string, sum: number) => {
  host({ [field]: "0" });
  counted = [{ node_id: NODE, _field: field, _value: String(sum) }];
};

/** A health frame, by its second: the numbers that are in it. */
interface Frame {
  at: number;
  ppm?: number;
  errorMs?: number;
  lookupFailures?: number;
}
/** A frame every ten seconds. */
const framesUntil = (end: number, numbers: (at: number) => Omit<Frame, "at">): Frame[] =>
  Array.from({ length: Math.floor(end / 10) }, (_, i) => ({ at: (i + 1) * 10, ...numbers((i + 1) * 10) }));

/** What one rule says while these frames come in, with a pass every 15 seconds, as the engine does it. */
async function play(id: string, frames: Frame[], until = frames.at(-1)!.at, firstPass = 15): Promise<string[]> {
  const watched = rule(id);
  const states = new Map<string, AlertState>();
  const said: string[] = [];
  for (let second = firstPass; second <= until; second += 15) {
    const arrived = frames.filter((frame) => frame.at <= second);
    const last = arrived.filter((frame) => frame.at > second - 600).at(-1);
    const recent = arrived.filter((frame) => frame.at > second - 300);
    latest = last
      ? [
          {
            node_id: NODE,
            _time: new Date(NOW.getTime() + last.at * 1000).toISOString(),
            ...(last.ppm !== undefined && { ingest_clock_drift_ppm_max: String(last.ppm) }),
            ...(last.errorMs !== undefined && { ingest_clock_error_ms_max: String(last.errorMs) }),
          },
        ]
      : [];
    const failures = recent.reduce((sum, frame) => sum + (frame.lookupFailures ?? 0), 0);
    counted = recent.length > 0 ? [{ node_id: NODE, _field: "ingest_lookup_failures", _value: String(failures) }] : [];

    const now = new Date(NOW.getTime() + second * 1000);
    const ctx = pass(now);
    const breaches = await watched.evaluate(ctx);
    const open = [...states.values()].filter((state) => state.status === "firing").map((state) => state.entity_id);
    const withoutData = await watched.withoutData!(ctx, open);
    const { upserts, events } = computeTransitions("prod", [...states.values()], new Map([[id, breaches]]), [watched], now, new Set(), new Map([[id, withoutData]]));
    for (const row of upserts) states.set(row.entity_id!, row as AlertState);
    said.push(...events.map((event) => `${second}s ${event.event_type} ${event.severity}`));
  }
  return said;
}

beforeEach(() => {
  maintenance = false;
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
  ] as const)("%d ms behind a clock the playout can't follow: %s", async (ms, expected) => {
    host({ ingest_clock_drift_ppm_max: "900", ingest_clock_error_ms_max: String(ms) });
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

  // What the node's own clock code says of a phone whose clock is right.
  test.each([
    ["on a clear path", [623, 343, 90, 64, 50, 40]],
    ["on a rough path", [1500, 1259, 215, 201, 90, 71, 53]],
    ["in a short queue", [235, 311, 54, 537, 297, 34, 35]],
  ])("the first estimates of a stream that starts %s: quiet", async (_which, estimates) => {
    const frames = framesUntil(300, (at) => ({ ppm: estimates[at / 10 - 1] ?? 10 }));
    // Whenever the engine looks.
    for (let firstPass = 1; firstPass <= 15; firstPass++) {
      expect(await play("ingest.clock_drift", frames, 300, firstPass)).toEqual([]);
    }
  });

  test("a node's clock that is really wrong is critical after two minutes", async () => {
    expect(await play("ingest.clock_drift", framesUntil(600, () => ({ ppm: 900 })))).toEqual(["120s fired crit"]);
  });

  test("a stream that starts a second late and catches up in half an hour: quiet", async () => {
    const drift = [235, 1095, 274, 120, 76, 55, 43];
    const frames = framesUntil(2400, (at) => ({ ppm: drift[at / 10 - 1] ?? 40, errorMs: Math.max(0, 1000 - at * 0.5) }));
    expect(await play("ingest.clock_error", frames)).toEqual([]);
  });

  test("a clock the playout can't follow: a warning, then critical", async () => {
    // At 900 ppm the playout falls 400 microseconds behind every second.
    const frames = framesUntil(1500, (at) => ({ ppm: 900, errorMs: at * 0.4 }));
    expect(await play("ingest.clock_error", frames)).toEqual(["375s fired warn", "1260s fired crit"]);
  });

  test("a node that goes silent in the first seconds of a stream: quiet", async () => {
    expect(await play("ingest.clock_drift", [{ at: 10, ppm: 954 }], 900)).toEqual([]);
  });
});

describe("a node's bandwidth", () => {
  afterEach(() => void (nicCapacityMbps = null));
  // 900 Mbps in and out together.
  const busy = () => host({ rx_bytes_per_sec: "62500000", tx_bytes_per_sec: "50000000" });

  test("counts with the speed that was set for the node, else with 1000 Mbps", async () => {
    busy();
    expect(await verdict("ingest.bandwidth")).toBe("warn");
    nicCapacityMbps = 10_000;
    busy();
    expect(await verdict("ingest.bandwidth")).toBe("quiet");
    nicCapacityMbps = 100;
    host({ rx_bytes_per_sec: "11000000", tx_bytes_per_sec: "0" });
    expect((await rule("ingest.bandwidth").evaluate(pass()))[0]).toMatchObject({ value: 88, message: expect.stringContaining("88.0% of its network speed") });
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
    [3, "quiet"],
    [4, "warn"],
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

  test("one phone that never gets an answer, checked once a minute: a warning", async () => {
    const frames = framesUntil(600, (at) => ({ lookupFailures: at % 60 === 0 ? 1 : 0 }));
    expect(await play("ingest.lookup_failures", frames)).toEqual(["240s fired warn"]);
  });

  test("an alert stays open while the node is silent, and closes on its good frames", async () => {
    const failing = framesUntil(120, () => ({ lookupFailures: 5 }));
    const fired = ["15s fired warn", "75s fired crit"];
    expect(await play("ingest.lookup_failures", failing, 1200)).toEqual(fired);
    const back = framesUntil(1200, () => ({ lookupFailures: 0 })).filter((frame) => frame.at > 900);
    expect(await play("ingest.lookup_failures", [...failing, ...back])).toEqual([...fired, "915s resolved crit"]);
  });
});

test.each(["ingest.clock_drift", "ingest.clock_error", "ingest.sessions_refused_full", "ingest.lookup_failures"])(
  "%s leaves a node in maintenance alone",
  async (id) => {
    host({ ingest_clock_drift_ppm_max: "700", ingest_clock_error_ms_max: "700" });
    counted = ["ingest_sessions_refused_full", "ingest_lookup_failures"].map((_field) => ({ node_id: NODE, _field, _value: "100" }));
    expect(await verdict(id)).not.toBe("quiet");
    maintenance = true;
    expect(await verdict(id)).toBe("quiet");
  },
);
