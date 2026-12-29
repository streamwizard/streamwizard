import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { ProbeSample } from "@repo/metrics";
import type { Env, ProbeResult, Registry } from "./types";

// Point every backing service at a closed local port so any code path that
// slips past the mocks fails fast instead of hanging on a real network call.
process.env.ALERT_ENV = "staging";
process.env.INFLUXDB_URL = "http://127.0.0.1:1";
process.env.INFLUXDB_TOKEN = "test";
process.env.INFLUXDB_ORG = "test";
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SECRET_KEY = "test";

// The RPC boundary is the thing under test — stub it with per-test handlers.
let snapshotResult: () => unknown = () => {
  throw new Error("snapshot handler not set");
};
const snapshotCalls: unknown[] = [];
const persistCalls: {
  states: Record<string, unknown>[];
  events: Record<string, unknown>[];
  lockName: string | null;
  owner: string;
}[] = [];

let persistFails = false;

// Spread the real exports: bun shares module mocks across test files.
const realAlerts = await import("@repo/supabase/queries/alerts/alerts");
mock.module("@repo/supabase/queries/alerts/alerts", () => ({
  ...realAlerts,
  fetchAlertTickSnapshot: async (_client: unknown, params: unknown) => {
    snapshotCalls.push(params);
    return snapshotResult();
  },
  persistAlertTick: async (_client: unknown, params: (typeof persistCalls)[number]) => {
    if (persistFails) throw new Error("couldn't save");
    persistCalls.push(params);
  },
}));

// A rule that reads a table fails at once instead of retrying a closed port.
const realSupabase = await import("@repo/supabase");
mock.module("@repo/supabase", () => ({
  ...realSupabase,
  supabase: {
    from: () => {
      throw new Error("no database in tests");
    },
  },
}));

// Real probes would fetch the staging site and node health URLs. rules/probes
// imports checkSslExpiry from the same module, so it must be stubbed too.
// The fleet nodes are probed like the real function does it: off the registry.
let nodesDown = false;
const realProbes = await import("./probes");
mock.module("./probes", () => ({
  ...realProbes,
  runProbes: async (_env: Env, registry: Registry, reportsHealth: ReadonlySet<string>) => {
    // Nothing listens on the ingest port in these tests.
    const ingest = realProbes.fleetTargets({ obsNodes: [], ingestNodes: registry.ingestNodes }, reportsHealth);
    return new Map<string, ProbeResult>([
      ...registry.obsNodes.map((n) => [`obs-node:${n.name}`, { id: `obs-node:${n.name}`, ok: !nodesDown, latencyMs: 1 }] as const),
      ...ingest.map((t) => [t.id, { id: t.id, ok: false, latencyMs: 1 }] as const),
    ]);
  },
  checkSslExpiry: async () => [],
  checkDomainExpiry: async () => [],
  SSL_HOSTNAMES: [],
}));

// When each node last reported; a node that isn't in it wrote nothing for a day.
let lastReports: { tagValue: string; lastSeen: string }[] = [];
// What InfluxDB knows of the ingest nodes and their streams.
let healthReporters: () => Promise<string[]> = async () => [];
let streamActivity: { sessionId: string; kbps: number }[] = [];
/** The results of the health checks, as they went to InfluxDB. */
let savedResults: ProbeSample[] = [];
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  trackProbeResult: (sample: ProbeSample) => void savedResults.push(sample),
  queryLastWriteByTag: async () => lastReports,
  queryNodesReportingHealth: () => healthReporters(),
  queryIngestStreamActivity: async () => streamActivity,
  queryLatestHostSystemFields: async () => [],
  queryHostSystemFieldSums: async () => [],
}));

const realNodeSessions = await import("@repo/supabase/queries/ingest/node-sessions");
mock.module("@repo/supabase/queries/ingest/node-sessions", () => ({
  ...realNodeSessions,
  getNodesOfOpenIngestSessions: async () => new Map([["sess-1", "ingest-uuid-1"]]),
}));

const { runEvaluationPass, parseTickSnapshot, registryFromSnapshot, overridesFromSnapshot, resetEngineState } =
  await import("./engine");
const { buildRules } = await import("./rules");

// Disabling every rule via the snapshot's rule_configs keeps evaluation from
// touching @repo/metrics/Influx at all — the disabled rules stay in the state
// machine, which is exactly the lever the resolve/notify tests use.
const disableAllRules = buildRules().map((r) => ({
  rule_id: r.id,
  enabled: false,
  warn: null,
  crit: null,
  for_ticks: null,
  envs: null,
}));

const disableAllRulesExcept = (...ruleIds: string[]) => disableAllRules.filter((r) => !ruleIds.includes(r.rule_id));

const outage = () => {
  throw new Error("supabase is down");
};

function makeSnapshot(over: Partial<Record<string, unknown>> = {}) {
  return {
    locked: true,
    obs_nodes: [
      {
        id: "obs-uuid-1",
        name: "obs-node-1",
        status: "linked",
        maintenance: false,
        created_at: "2026-08-01T00:00:00+00:00",
        api_url: "http://10.0.0.1:8080",
      },
    ],
    ingest_nodes: [],
    live_ingest_sessions: [{ id: "sess-1", started_at: "2026-08-16T00:00:00+00:00" }],
    any_channel_live: true,
    rule_configs: disableAllRules,
    notification_config: null,
    alert_states: [] as unknown[],
    ...over,
  };
}

function firingState(ruleId: string, entityId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    rule_id: ruleId,
    env: "staging",
    entity_id: entityId,
    status: "firing",
    severity: "crit",
    consecutive_breaches: 3,
    first_fired_at: "2026-08-16T00:00:00+00:00",
    last_notified_at: "2026-08-16T00:00:00+00:00",
    silenced_until: null,
    notify_failed: false,
    last_value: 99,
    message: "it burns",
    updated_at: "2026-08-16T00:00:00+00:00",
    ...over,
  };
}

describe("parseTickSnapshot", () => {
  it("accepts a full snapshot and the contested-lock miniature", () => {
    expect(parseTickSnapshot(makeSnapshot())).toMatchObject({ locked: true });
    expect(parseTickSnapshot({ locked: false })).toBe("not-locked");
  });

  it("throws on a malformed payload instead of quietly emptying the registry", () => {
    expect(() => parseTickSnapshot(makeSnapshot({ obs_nodes: "nope" }))).toThrow();
    expect(() => parseTickSnapshot(null)).toThrow();
    expect(() => parseTickSnapshot({})).toThrow();
  });

  it("has the speed of an ingest node, also from a database that doesn't have it yet", () => {
    const node = { id: "n", name: "ingest-1", status: "linked", maintenance: false, created_at: "2026-08-01T00:00:00+00:00" };
    const parsed = parseTickSnapshot(makeSnapshot({ ingest_nodes: [{ ...node, nic_capacity_mbps: 10_000 }, node] }));
    if (parsed === "not-locked") throw new Error("unexpected");
    expect(registryFromSnapshot(parsed).ingestNodes.map((n) => n.nicCapacityMbps)).toEqual([10_000, null]);
  });

  it("maps registry and overrides field-for-field", () => {
    const parsed = parseTickSnapshot(
      makeSnapshot({
        rule_configs: [
          { rule_id: "gpu.temp_high", enabled: true, warn: 70, crit: null, for_ticks: 3, envs: ["prod"] },
        ],
      }),
    );
    if (parsed === "not-locked") throw new Error("unexpected");

    const registry = registryFromSnapshot(parsed);
    expect(registry.obsNodes).toEqual([
      {
        id: "obs-uuid-1",
        name: "obs-node-1",
        status: "linked",
        maintenance: false,
        createdAt: "2026-08-01T00:00:00+00:00",
        apiUrl: "http://10.0.0.1:8080",
      },
    ]);
    expect(registry.liveIngestSessions).toEqual([
      { sessionId: "sess-1", startedAt: "2026-08-16T00:00:00+00:00" },
    ]);
    expect(registry.anyChannelLive).toBe(true);

    expect(overridesFromSnapshot(parsed)).toEqual({
      "gpu.temp_high": { enabled: true, warn: 70, crit: null, forTicks: 3, envs: ["prod"] },
    });
  });
});

describe("registryFromSnapshot: proxmox", () => {
  it("defaults the VM alert settings to empty on a database without them", () => {
    const parsed = parseTickSnapshot(makeSnapshot());
    if (parsed === "not-locked") throw new Error("unexpected");
    expect(registryFromSnapshot(parsed).proxmoxVmAlertSettings).toEqual([]);
  });

  it("carries the per-VM alert settings", () => {
    const parsed = parseTickSnapshot(makeSnapshot({ proxmox_vm_alert_settings: [{ host: "pve1", vmid: 100, rules: ["vm.down"] }] }));
    if (parsed === "not-locked") throw new Error("unexpected");
    expect(registryFromSnapshot(parsed).proxmoxVmAlertSettings).toEqual([{ host: "pve1", vmid: 100, rules: ["vm.down"] }]);
  });
});

describe("runEvaluationPass", () => {
  beforeEach(() => {
    resetEngineState();
    nodesDown = false;
    persistFails = false;
    persistCalls.length = 0;
  });
  afterEach(() => {
    setSystemTime();
  });

  it("fails open when the snapshot RPC dies: the pass still runs, nothing persists", async () => {
    snapshotResult = outage;

    const summary = await runEvaluationPass();

    expect(summary.skipped).toBe(false);
    expect(summary.envs).toHaveLength(1);
    expect(summary.envs[0]?.rulesEvaluated).toBeGreaterThan(0);
    // The best-effort lock release is skipped too — persistAlertTick IS the
    // release, and it would just fail against a dead Supabase. One attempt
    // is made and swallowed:
    expect(persistCalls).toHaveLength(1);
    expect(persistCalls[0]).toMatchObject({ states: [], events: [], lockName: "alert-worker" });
  });

  it("alerts on the outage itself once the snapshot keeps failing", async () => {
    snapshotResult = () => makeSnapshot({ rule_configs: disableAllRulesExcept("probe.fail") });
    expect((await runEvaluationPass()).envs[0]?.breaches).toBe(0);

    snapshotResult = outage;
    const fired = [];
    for (let pass = 0; pass < 3; pass++) fired.push((await runEvaluationPass()).envs[0]?.fired);

    // Fires on the second failed pass, then stays open without firing again.
    expect(fired).toEqual([0, 1, 0]);
  });

  it("keeps the result of every health check, also of the database while it is down", async () => {
    snapshotResult = () => makeSnapshot();
    savedResults = [];
    await runEvaluationPass();
    expect(savedResults.map(({ id, ok }) => [id, ok])).toEqual([
      ["obs-node:obs-node-1", true],
      ["supabase", true],
    ]);

    nodesDown = true;
    snapshotResult = outage;
    savedResults = [];
    await runEvaluationPass();
    // The nodes are still known from the last good snapshot.
    expect(savedResults.map(({ id, ok }) => [id, ok])).toEqual([
      ["obs-node:obs-node-1", false],
      ["supabase", false],
    ]);
  });

  it("skips the pass when another worker holds the lock", async () => {
    snapshotResult = () => ({ locked: false });

    const summary = await runEvaluationPass();

    expect(summary.skipped).toBe(true);
    expect(summary.reason).toContain("lock");
    expect(summary.envs).toHaveLength(0);
    expect(persistCalls).toHaveLength(0);
  });

  it("a healthy quiet tick evaluates nothing and spends exactly one write releasing the lock", async () => {
    snapshotResult = () => makeSnapshot();

    const summary = await runEvaluationPass();

    expect(summary.skipped).toBe(false);
    expect(summary.envs[0]?.rulesEvaluated).toBe(0); // every rule disabled
    expect(summary.envs[0]?.ruleErrors).toBe(0);
    expect(persistCalls).toHaveLength(1);
    expect(persistCalls[0]).toMatchObject({ states: [], events: [], lockName: "alert-worker" });
    expect(persistCalls[0]?.owner).toMatch(/[0-9a-f-]{36}/);
  });

  it("releases the lease after a malformed payload, then fails open without persisting state", async () => {
    snapshotResult = () => makeSnapshot({ alert_states: "corrupt" });

    const summary = await runEvaluationPass();

    expect(summary.skipped).toBe(false);
    // Exactly one persist call: the empty best-effort lock release. The
    // pass's own state write is skipped because the snapshot was unusable.
    expect(persistCalls).toHaveLength(1);
    expect(persistCalls[0]).toMatchObject({ states: [], events: [], lockName: "alert-worker" });
  });

  it("resolves a firing alert whose rule was disabled, and folds notify_failed into the same persist", async () => {
    // staging's default route wants Discord for warn+crit, but no channel or
    // token is configured in this test env — dispatch reports the resolved
    // notification as failed, which must land as notify_failed=true on the
    // SAME persist call, plus a notify_failed history event.
    snapshotResult = () => makeSnapshot({ alert_states: [firingState("gpu.temp_high", "obs-uuid-1")] });

    const summary = await runEvaluationPass();

    expect(summary.envs[0]?.resolved).toBe(1);
    expect(summary.envs[0]?.notifyFailures).toBe(1);
    expect(persistCalls).toHaveLength(1);

    const call = persistCalls[0]!;
    expect(call.states).toHaveLength(1);
    expect(call.states[0]).toMatchObject({
      rule_id: "gpu.temp_high",
      entity_id: "obs-uuid-1",
      status: "ok",
      notify_failed: true,
      // Kept so the message can be sent again on the same route.
      severity: "crit",
    });
    const eventTypes = call.events.map((e) => e.event_type).sort();
    expect(eventTypes).toEqual(["notify_failed", "resolved"]);
  });

  describe("with a Discord channel", () => {
    const sent: string[] = [];
    /** Entities whose message Discord never answers. */
    let hangsFor: string | null = null;

    beforeEach(() => {
      sent.length = 0;
      hangsFor = null;
      process.env.DISCORD_BOT_TOKEN = "test-token";
      process.env.ALERT_DISCORD_CHANNEL_ID = "channel-1";
      const discord = async (_url: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body);
        const entity = ["node-a", "node-b"].find((id) => body.includes(id)) ?? "unknown";
        if (entity === hangsFor) return new Promise<Response>(() => {});
        sent.push(entity);
        return Response.json({ id: "message-1" });
      };
      spyOn(globalThis, "fetch").mockImplementation(Object.assign(discord, { preconnect: () => {} }));
    });
    afterEach(() => {
      delete process.env.DISCORD_BOT_TOKEN;
      delete process.env.ALERT_DISCORD_CHANNEL_ID;
      spyOn(globalThis, "fetch").mockRestore();
    });

    /** What the database holds after every write so far. */
    const savedStates = (states: Record<string, unknown>[]) => {
      const rows = new Map(states.map((s) => [s.entity_id, s]));
      for (const call of persistCalls) for (const s of call.states) rows.set(s.entity_id, s);
      return [...rows.values()];
    };

    it("sends only the rest after a restart in the middle of a pass", async () => {
      const start = Date.parse("2026-08-16T12:00:00Z");
      setSystemTime(start);
      const before = [firingState("gpu.temp_high", "node-a"), firingState("gpu.temp_high", "node-b")];
      snapshotResult = () => makeSnapshot({ alert_states: before });

      hangsFor = "node-b";
      void runEvaluationPass(); // Never finishes: the worker is stopped here.
      while (sent.length === 0 || persistCalls.length < 2) await Bun.sleep(1);
      expect(sent).toEqual(["node-a"]);
      // Written down as owed before the first message went out.
      expect(persistCalls[0]?.states.map((s) => [s.entity_id, s.notify_failed])).toEqual([["node-a", true], ["node-b", true]]);

      hangsFor = null;
      const afterStop = savedStates(before);
      resetEngineState();
      persistCalls.length = 0;
      setSystemTime(start + 90_000);
      snapshotResult = () => makeSnapshot({ alert_states: afterStop });
      await runEvaluationPass();

      expect(sent).toEqual(["node-a", "node-b"]);
      expect(savedStates([]).map((s) => [s.entity_id, s.notify_failed])).toEqual([["node-b", false]]);
    });

    it("saves the history once, however many times a pass saves", async () => {
      snapshotResult = () =>
        makeSnapshot({ alert_states: [firingState("gpu.temp_high", "node-a"), firingState("gpu.temp_high", "node-b")] });
      await runEvaluationPass();

      expect(sent).toEqual(["node-a", "node-b"]);
      const history = persistCalls.flatMap((call) => call.events.map((e) => [e.entity_id, e.event_type]));
      expect(history).toEqual([["node-a", "resolved"], ["node-b", "resolved"]]);
      expect(persistCalls.filter((call) => call.lockName !== null)).toHaveLength(1);
      expect(persistCalls.at(-1)?.lockName).toBe("alert-worker");
    });

    it("sends the messages, and tries the database once more at the end, when saving fails", async () => {
      persistFails = true;
      snapshotResult = () =>
        makeSnapshot({ alert_states: [firingState("gpu.temp_high", "node-a"), firingState("gpu.temp_high", "node-b")] });
      await runEvaluationPass();
      expect(sent).toEqual(["node-a", "node-b"]);

      persistFails = false;
      snapshotResult = () =>
        makeSnapshot({ alert_states: [firingState("gpu.temp_high", "node-a"), firingState("gpu.temp_high", "node-b")] });
      await runEvaluationPass();
      expect(sent).toEqual(["node-a", "node-b"]);
      expect(persistCalls.flatMap((call) => call.events.map((e) => e.event_type))).toEqual(["resolved", "resolved"]);
    });
  });

  it("keeps an alert firing while its rule cannot be evaluated", async () => {
    // The rule queries InfluxDB, which refuses the connection here.
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: disableAllRulesExcept("ws.auth_failure_spike"),
        alert_states: [firingState("ws.auth_failure_spike", "")],
      });

    const summary = await runEvaluationPass();

    expect(summary.envs[0]).toMatchObject({ rulesEvaluated: 1, ruleErrors: 1, resolved: 0 });
    expect(persistCalls).toHaveLength(1);
    expect(persistCalls[0]).toMatchObject({ states: [], events: [] });
  });

  it("keeps watching the known nodes, with the admin's rule settings, when the next snapshot fails", async () => {
    nodesDown = true;
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: disableAllRulesExcept("probe.node_unreachable"),
        alert_states: [firingState("probe.node_unreachable", "obs-node:obs-node-1", { severity: "warn" })],
      });
    await runEvaluationPass();

    snapshotResult = outage;
    const stillDown = await runEvaluationPass();
    expect(stillDown.envs[0]).toMatchObject({ rulesEvaluated: 1, breaches: 1, fired: 0, resolved: 0 });

    // The firing state came from the mirror, so a node that recovers during
    // the outage resolves.
    nodesDown = false;
    const recovered = await runEvaluationPass();
    expect(recovered.envs[0]).toMatchObject({ breaches: 0, resolved: 1 });
  });

  it("leaves rules about who is live alone while the snapshot fails", async () => {
    const liveRules = ["ingest.stream_stall", "eventsub.silence"];
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: disableAllRulesExcept(...liveRules),
        alert_states: [firingState("ingest.stream_stall", "sess-1"), firingState("eventsub.silence", "")],
      });
    expect((await runEvaluationPass()).envs[0]?.rulesEvaluated).toBe(2);

    snapshotResult = outage;
    const summary = await runEvaluationPass();
    expect(summary.envs[0]).toMatchObject({ rulesEvaluated: 0, ruleErrors: 0, fired: 0, resolved: 0 });
  });

  it("sends an undelivered alert again, also while the snapshot fails", async () => {
    // No channel is configured in this test env, so every attempt fails.
    nodesDown = true;
    const start = Date.parse("2026-08-16T12:00:00Z");
    setSystemTime(start);
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: disableAllRulesExcept("probe.node_unreachable"),
        alert_states: [
          firingState("probe.node_unreachable", "obs-node:obs-node-1", {
            severity: "warn",
            last_notified_at: "2026-08-16T11:50:00+00:00",
            notify_failed: true,
          }),
        ],
      });

    expect((await runEvaluationPass()).envs[0]?.notifyFailures).toBe(1);
    expect(persistCalls[0]?.states[0]).toMatchObject({ status: "firing", notify_failed: true });
    expect(persistCalls[0]?.events).toEqual([]);

    snapshotResult = outage;
    setSystemTime(start + 15_000);
    expect((await runEvaluationPass()).envs[0]?.notifyFailures).toBe(0);
    setSystemTime(start + 120_000);
    expect((await runEvaluationPass()).envs[0]?.notifyFailures).toBe(1);
  });

  it("keeps an alert as it was, without an error, when its rule has no data to go on", async () => {
    // checkSslExpiry is mocked to know no certificate at all.
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: [
          ...disableAllRulesExcept("probe.ssl_expiry"),
          { rule_id: "probe.ssl_expiry", enabled: true, warn: null, crit: null, for_ticks: null, envs: ["staging"] },
        ],
        alert_states: [firingState("probe.ssl_expiry", "a.example")],
      });

    const summary = await runEvaluationPass();

    expect(summary.envs[0]).toMatchObject({ rulesEvaluated: 1, ruleErrors: 0, resolved: 0 });
  });

  it("keeps a silent node's alert open after a day without data, until the node reports again", async () => {
    snapshotResult = () =>
      makeSnapshot({
        rule_configs: disableAllRulesExcept("obs.node_silent"),
        alert_states: [firingState("obs.node_silent", "obs-uuid-1")],
      });

    lastReports = [];
    expect((await runEvaluationPass()).envs[0]).toMatchObject({ rulesEvaluated: 1, ruleErrors: 0, resolved: 0 });
    expect(persistCalls[0]).toMatchObject({ states: [], events: [] });

    lastReports = [{ tagValue: "obs-uuid-1", lastSeen: new Date().toISOString() }];
    expect((await runEvaluationPass()).envs[0]).toMatchObject({ resolved: 1 });
  });

  // Every ingest rule and the probe rule, over many passes with a fake clock.
  describe.each([15, 60])("an ingest node, with a pass every %i seconds", (tickSeconds) => {
    const NODE = "ingest-uuid-1";
    const SESSION = "sess-1";
    const start = Date.parse("2026-08-16T12:00:00Z");
    const ingestRuleIds = buildRules().map((r) => r.id).filter((id) => id.startsWith("ingest."));
    let nodeStopsAt: number;
    let streamStopsAt: number;
    let rows: Map<string, Record<string, unknown>>;

    beforeEach(() => {
      process.env.TICK_SECONDS = String(tickSeconds);
      nodeStopsAt = streamStopsAt = Number.POSITIVE_INFINITY;
      rows = new Map();
      healthReporters = async () => [NODE];
      snapshotResult = () =>
        makeSnapshot({
          rule_configs: disableAllRulesExcept(...ingestRuleIds, "probe.node_unreachable"),
          obs_nodes: [],
          ingest_nodes: [
            { id: NODE, name: "ingest-1", status: "linked", maintenance: false, created_at: "2026-08-01T00:00:00+00:00", tailscale_ip: "100.64.0.20" },
          ],
          live_ingest_sessions: [{ id: SESSION, started_at: "2026-08-16T11:00:00+00:00" }],
          alert_states: [...rows.values()],
        });
    });
    afterEach(() => {
      delete process.env.TICK_SECONDS;
      healthReporters = async () => [];
      streamActivity = [];
      lastReports = [];
    });

    /** Runs the passes of this stretch; answers with the alerts that fired and resolved. */
    async function passes(fromMin: number, toMin: number): Promise<string[]> {
      const seen: string[] = [];
      for (let now = start + fromMin * 60_000; now < start + toMin * 60_000; now += tickSeconds * 1000) {
        setSystemTime(now);
        // Its health comes every 10 seconds, the stream's sample every second.
        const reportedAt = Math.floor(Math.min(now, nodeStopsAt) / 10_000) * 10_000;
        lastReports = [{ tagValue: NODE, lastSeen: new Date(reportedAt).toISOString() }];
        const sampleAt = Math.min(now, nodeStopsAt, streamStopsAt);
        streamActivity = now - sampleAt < 120_000 ? [{ sessionId: SESSION, kbps: 4500 }] : [];

        persistCalls.length = 0;
        const summary = await runEvaluationPass();
        expect(summary.envs[0]?.ruleErrors).toBe(0);
        for (const call of persistCalls) {
          for (const row of call.states) rows.set(`${row.rule_id} ${row.entity_id}`, row);
          seen.push(...call.events.filter((e) => e.event_type !== "notify_failed").map((e) => `${e.event_type} ${e.rule_id}`));
        }
      }
      return seen;
    }

    it("that reports its health and has a normal stream gives no alert", async () => {
      expect(await passes(0, 10)).toEqual([]);
    });

    it("that stops gives one alert, also for the stream it had, and closes it when it is back", async () => {
      expect(await passes(0, 2)).toEqual([]);
      nodeStopsAt = start + 2 * 60_000;
      expect(await passes(2, 14)).toEqual(["fired ingest.node_silent"]);
      nodeStopsAt = Number.POSITIVE_INFINITY;
      expect(await passes(14, 24)).toEqual(["resolved ingest.node_silent"]);
    });

    it("that runs while its stream stands still gives one alert for the stream", async () => {
      streamStopsAt = start + 60_000;
      expect(await passes(0, 12)).toEqual(["fired ingest.stream_stall"]);
    });

    it("that doesn't report its health is still asked on its port", async () => {
      healthReporters = async () => [];
      expect(await passes(0, 10)).toEqual(["fired probe.node_unreachable"]);
    });

    it("keeps its last known way of reporting when InfluxDB doesn't answer", async () => {
      expect(await passes(0, 2)).toEqual([]);
      healthReporters = async () => {
        throw new Error("no answer");
      };
      expect(await passes(2, 12)).toEqual([]);
      // A worker that just started knows nothing yet, and asks the port.
      resetEngineState();
      expect(await passes(12, 20)).toEqual(["fired probe.node_unreachable"]);
    });
  });

  describe("changes that could not be saved", () => {
    const nodeAlert = (over: Record<string, unknown> = {}) =>
      firingState("probe.node_unreachable", "obs-node:obs-node-1", { severity: "warn", ...over });
    const nodeRuleOnly = disableAllRulesExcept("probe.node_unreachable");

    it("saves an incident that began during an outage, and resolves it afterwards", async () => {
      const start = Date.parse("2026-08-16T12:00:00Z");
      setSystemTime(start);
      const healthy = () => makeSnapshot({ rule_configs: disableAllRulesExcept("probe.fail") });
      snapshotResult = healthy;
      await runEvaluationPass();

      snapshotResult = outage;
      await runEvaluationPass();
      setSystemTime(start + 15_000);
      expect((await runEvaluationPass()).envs[0]?.fired).toBe(1);

      snapshotResult = healthy;
      setSystemTime(start + 30_000);
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(1);

      const saved = persistCalls.at(-1)!;
      expect(saved.states).toEqual([expect.objectContaining({ rule_id: "probe.fail", entity_id: "supabase", status: "ok" })]);
      // The history keeps the time it happened, not the time it was saved.
      expect(saved.events.filter((e) => e.event_type !== "notify_failed")).toEqual([
        expect.objectContaining({ event_type: "fired", created_at: new Date(start + 15_000).toISOString() }),
        expect.objectContaining({ event_type: "resolved" }),
      ]);

      await runEvaluationPass();
      expect(persistCalls.at(-1)).toMatchObject({ states: [], events: [] });
    });

    it("does not resolve twice what resolved during an outage", async () => {
      nodesDown = true;
      snapshotResult = () => makeSnapshot({ rule_configs: nodeRuleOnly, alert_states: [nodeAlert()] });
      await runEvaluationPass();

      snapshotResult = outage;
      nodesDown = false;
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(1);

      snapshotResult = () => makeSnapshot({ rule_configs: nodeRuleOnly, alert_states: [nodeAlert()] });
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(0);
      expect(persistCalls.at(-1)?.states).toEqual([
        expect.objectContaining({ entity_id: "obs-node:obs-node-1", status: "ok" }),
      ]);
    });

    it("takes a silence from the database, not from before the outage", async () => {
      nodesDown = true;
      snapshotResult = () => makeSnapshot({ rule_configs: nodeRuleOnly, alert_states: [nodeAlert()] });
      await runEvaluationPass();
      snapshotResult = outage;
      await runEvaluationPass();

      const silencedUntil = "2099-01-01T00:00:00+00:00";
      snapshotResult = () =>
        makeSnapshot({ rule_configs: nodeRuleOnly, alert_states: [nodeAlert({ silenced_until: silencedUntil })] });
      nodesDown = false;
      // Silenced, so the resolve is saved but not sent.
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(0);
      expect(persistCalls.at(-1)?.states).toEqual([expect.objectContaining({ status: "ok", silenced_until: silencedUntil })]);
    });

    it("saves them with the next pass when only the save failed", async () => {
      snapshotResult = () => makeSnapshot({ rule_configs: nodeRuleOnly, alert_states: [nodeAlert()] });
      persistFails = true;
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(1);

      persistFails = false;
      expect((await runEvaluationPass()).envs[0]?.resolved).toBe(0);
      expect(persistCalls.at(-1)?.states).toEqual([expect.objectContaining({ status: "ok" })]);
      expect(persistCalls.at(-1)?.events.map((e) => e.event_type)).toEqual(["resolved", "notify_failed"]);
    });

    it("trusts an open alert in the database over a worker that started during the outage", async () => {
      snapshotResult = outage;
      await runEvaluationPass();

      snapshotResult = () =>
        makeSnapshot({
          rule_configs: disableAllRulesExcept("probe.fail"),
          alert_states: [firingState("probe.fail", "supabase")],
        });
      await runEvaluationPass();
      expect(persistCalls.at(-1)?.events).toContainEqual(
        expect.objectContaining({ rule_id: "probe.fail", entity_id: "supabase", event_type: "resolved" }),
      );
    });
  });
});
