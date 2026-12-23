import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test";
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

// Spread the real exports: bun shares module mocks across test files.
const realAlerts = await import("@repo/supabase/queries/alerts/alerts");
mock.module("@repo/supabase/queries/alerts/alerts", () => ({
  ...realAlerts,
  fetchAlertTickSnapshot: async (_client: unknown, params: unknown) => {
    snapshotCalls.push(params);
    return snapshotResult();
  },
  persistAlertTick: async (_client: unknown, params: (typeof persistCalls)[number]) => {
    persistCalls.push(params);
  },
}));

// Real probes would fetch the staging site and node health URLs. rules/probes
// imports checkSslExpiry from the same module, so it must be stubbed too.
// The fleet nodes are probed like the real function does it: off the registry.
let nodesDown = false;
const realProbes = await import("./probes");
mock.module("./probes", () => ({
  ...realProbes,
  runProbes: async (_env: Env, registry: Registry) =>
    new Map<string, ProbeResult>(
      registry.obsNodes.map((n) => [`obs-node:${n.name}`, { id: `obs-node:${n.name}`, ok: !nodesDown, latencyMs: 1 }]),
    ),
  checkSslExpiry: async () => [],
  SSL_HOSTNAMES: [],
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
});
