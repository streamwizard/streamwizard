import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { BackupPollData } from "@repo/backups";
import type { AlertState } from "@repo/supabase/queries/alerts/alerts";
import type { EnvContext, ProbeResult, ProxmoxVmAlertSetting, RegistryNode } from "./types";

// Missing data never closes an alert. Per rule: the data stops (the alert
// stays), good data arrives (it closes), and the thing is taken out on purpose
// (it closes too).

const NOW = new Date("2026-10-06T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** What the metrics database answers. Everything left out is an empty answer. */
type Answers = Record<string, unknown>;
let answers: Answers = {};
let certificates: { hostname: string; daysRemaining: number }[] = [];
let domains: typeof certificates = [];
const EMPTY: Answers = { queryTraefikSpeedCounts: new Map(), queryServerSnapshot: null, queryServerOomKills: 0 };
const answer = (name: string) => async () => answers[name] ?? EMPTY[name] ?? [];

// Keep every other export real: bun's module mocks are process-wide.
const realMetrics = await import("@repo/metrics");
const QUERIES = [
  "queryLatestObsNodeFields",
  "queryLatestHostSystemFields",
  "queryHostSystemFieldSums",
  "queryLastWriteByTag",
  "queryEventsubConnectionLatest",
  "queryEventsubShardLatest",
  "queryLatestProxmoxGuests",
  "queryLatestProxmoxNodes",
  "queryProxmoxStorages",
  "queryAppContainers",
  "queryAppTasks",
  "queryAppSnapshot",
  "queryServerSnapshot",
  "queryTraefikStatusCounts",
  "queryTraefikSpeedCounts",
  "queryJobStatus",
];
mock.module("@repo/metrics", () => ({ ...realMetrics, ...Object.fromEntries(QUERIES.map((name) => [name, answer(name)])) }));
const realProbes = await import("./probes");
mock.module("./probes", () => ({ ...realProbes, SSL_HOSTNAMES: ["a.example", "b.example"], checkSslExpiry: async () => certificates, checkDomainExpiry: async () => domains }));

const { buildRules } = await import("./rules");
const { computeTransitions } = await import("./state");
const { resetBackupRuleCache } = await import("./rules/backup");
const { NoDataError } = await import("./rules/no-data");

const orgBefore = process.env.INFLUXDB_ORG;
afterAll(() => {
  if (orgBefore === undefined) delete process.env.INFLUXDB_ORG;
  else process.env.INFLUXDB_ORG = orgBefore;
});

const node = (over: Partial<RegistryNode> = {}): RegistryNode => ({
  id: "node-1",
  name: "node-1",
  status: "linked",
  maintenance: false,
  createdAt: ago(9999),
  ...over,
});

interface World {
  metrics?: Answers;
  certs?: typeof certificates;
  domains?: typeof certificates;
  obsNodes?: RegistryNode[];
  ingestNodes?: RegistryNode[];
  vmSettings?: ProxmoxVmAlertSetting[];
  probes?: Record<string, boolean | "ready">;
  backups?: BackupPollData;
}

function contextOf(world: World): EnvContext {
  answers = world.metrics ?? {};
  certificates = world.certs ?? [];
  domains = world.domains ?? [];
  resetBackupRuleCache();
  const events = { select: () => events, eq: () => events, gte: () => events, order: () => events, limit: async () => ({ data: [], error: null }) };
  return {
    env: "prod",
    now: NOW,
    supabase: {
      from: (table: string) =>
        table === "backup_poll_state" ? { select: async () => ({ data: world.backups ? [{ data: world.backups }] : [], error: null }) } : events,
    },
    registry: {
      obsNodes: world.obsNodes ?? [node()],
      ingestNodes: world.ingestNodes ?? [node()],
      services: ["rest-api"],
      liveIngestSessions: [],
      anyChannelLive: false,
      proxmoxVmAlertSettings: world.vmSettings ?? [],
    },
    probeResults: new Map(Object.entries(world.probes ?? {}).map(([id, state]): [string, ProbeResult] => [id, { id, ok: state !== false, ready: state === "ready" || undefined, latencyMs: 1 }])),
  } as unknown as EnvContext;
}

const openAlert = (ruleId: string, entityId: string): AlertState => ({
  id: "s1",
  rule_id: ruleId,
  env: "prod",
  entity_id: entityId,
  status: "firing",
  severity: "crit",
  consecutive_breaches: 5,
  first_fired_at: ago(1500),
  last_notified_at: ago(1),
  silenced_until: null,
  notify_failed: false,
  last_value: 99,
  message: "it burns",
  updated_at: ago(1),
});

/** One pass over one rule with one open alert, the way the engine does it. */
async function afterPass(ruleId: string, entityId: string, world: World): Promise<"open" | "closed"> {
  const rule = buildRules().find((r) => r.id === ruleId)!;
  const ctx = contextOf(world);
  const unknown = new Set<string>();
  let breaches: Awaited<ReturnType<typeof rule.evaluate>> = [];
  let withoutData: string[] = [];
  try {
    breaches = await rule.evaluate(ctx);
    withoutData = (await rule.withoutData?.(ctx, [entityId])) ?? [];
  } catch (error) {
    if (!(error instanceof NoDataError)) throw error;
    unknown.add(ruleId);
  }
  const { events } = computeTransitions(
    "prod",
    [openAlert(ruleId, entityId)],
    new Map([[ruleId, breaches]]),
    [rule],
    NOW,
    unknown,
    new Map([[ruleId, withoutData]]),
  );
  return events.some((e) => e.event_type === "resolved") ? "closed" : "open";
}

const obs = (fields: Record<string, number>, nodeId = "node-1") => ({ metrics: { queryLatestObsNodeFields: [{ nodeId, fields }] } });
const host = (fields: Record<string, number>, minutesAgo = 0) => ({ metrics: { queryLatestHostSystemFields: [{ nodeId: "node-1", time: ago(minutesAgo), fields }] } });
const maintenance = { obsNodes: [node({ maintenance: true })], ingestNodes: [node({ maintenance: true })] };
const removed = { obsNodes: [], ingestNodes: [] };

const guest = (over = {}) => ({ nodename: "pve1", vmid: 100, name: "web", type: "qemu", time: ago(0), status: "running", tags: ["streamwizard"], fields: { cpu: 0.1, mem: 1, maxmem: 10, pressureiosome: 0 }, ...over });
const pve = (over = {}) => ({ host: "pve1", time: ago(0), fields: { cpu: 0.1, memused: 1, memtotal: 10 }, ...over });
const storage = (over = {}) => ({ key: "pve1:local", nodename: "pve1", storage: "local", type: "dir", total: 100, used: 10, avail: 90, active: true, enabled: true, shared: false, content: "iso", time: ago(0), ...over });
const optedIn = [{ host: "pve1", vmid: 100, rules: ["vm.down", "vm.cpu_high", "vm.mem_high", "vm.io_pressure_high"] }];
const vm = (guests: unknown[], nodes: unknown[] = [pve()], vmSettings = optedIn): World => ({
  metrics: { queryLatestProxmoxGuests: guests, queryLatestProxmoxNodes: nodes },
  vmSettings,
});

const container = (over = {}) => ({ key: "prod:rest-api", app: "rest-api", env: "prod", service: "s", name: "c1", state: "running", startedAt: ago(999), finishedAt: null, exitCode: 0, oomKilled: false, restartCount: 0, health: "healthy", failingStreak: 0, lastSeen: ago(0), ...over });
const site = container({ key: "prod:web-admin", app: "web-admin" });
const jobStatus = (job: string, lastRunMinutesAgo: number) => ({ job, intervalMs: 3_600_000, startedAt: NOW.getTime() - 86_400_000, lastRunAt: NOW.getTime() - lastRunMinutesAgo * 60_000 });
const otherApp = container({ key: "prod:ws-server", app: "ws-server", name: "c2" });
const telegraf = { queryLastWriteByTag: [{ tagValue: "dokploy", lastSeen: ago(0) }] };
const memory = (app: string) => ({ key: `prod:${app}`, app, env: "prod", service: "s", cpuPct: 1, memBytes: 1024, memTotalBytes: 1024, netRxBps: 0, netTxBps: 0, time: ago(0) });

const beat = (minutesAgo: number, over = {}) => ({ service: "bot", shardId: "3", connected: true, time: ago(minutesAgo), ...over });

const H = 3600;
const backups = (snapshots: { id: string; hoursAgo: number; sizeBytes?: number | null }[], over: { pbs?: boolean; alsoInJob?: number[] } = {}): BackupPollData => {
  const health = { okAt: ago(1), attemptAt: ago(1), error: null, failingSince: null };
  const nowSec = NOW.getTime() / 1000;
  return {
    version: 1,
    datastore: "nas",
    namespace: "streamwizard",
    pbs: {
      health,
      data:
        over.pbs === false
          ? null
          : {
              datastore: { totalBytes: 100, usedBytes: 10, availBytes: 90 },
              snapshots: snapshots.map((s) => ({ type: "vm", id: s.id, time: nowSec - s.hoursAgo * H, sizeBytes: s.sizeBytes === undefined ? 1 : s.sizeBytes, comment: null, verification: "ok" as const, protected: false })),
              gc: { id: "nas", kind: "gc", state: "ok", stateText: "OK", lastRunAt: nowSec - H, nextRunAt: null, schedule: null },
              verifyJobs: [],
              pruneJobs: [],
            },
    },
    pve: { pve1: { health, data: { node: "pve1", jobs: [{ id: "j", enabled: true, schedule: "03:00", storage: "pbs", selection: "list", pool: null, vmids: [...snapshots.map((s) => Number(s.id)), ...(over.alsoInJob ?? [])] }], guests: [], failedRuns: [] } } },
  };
};

type Case = { rule: string; entity: string; missing: Record<string, World>; good: World; outOnPurpose?: Record<string, World> };

const obsCase = (rule: string, good: Record<string, number>): Case => ({
  rule,
  entity: "node-1",
  missing: { "the node is silent": {}, "the node leaves this number out": obs({ other: 1 }), "only another node reports": obs(good, "node-2") },
  good: obs(good),
  outOnPurpose: { "in maintenance": maintenance, "removed": removed },
});
const ingestCase = (rule: string, good: Record<string, number>): Case => ({
  rule,
  entity: "node-1",
  missing: { "the host is silent": {}, "the host leaves this number out": host({ other: 1 }) },
  good: host(good),
  outOnPurpose: { "in maintenance": maintenance, "removed": removed },
});
/** The clock of a node's phones: with no phone connected there is nothing to judge. */
const clockCase = (rule: string, field: string): Case => ({
  rule,
  entity: "node-1",
  missing: { "the node is silent": {}, "the node just went silent": host({ [field]: 1 }, 1) },
  good: host({ [field]: 1 }),
  outOnPurpose: { "no phone is connected": host({}), "in maintenance": maintenance, "removed": removed },
});
/** What a node counted: a health frame always has it, also when it is 0. */
const countCase = (rule: string, field: string): Case => {
  const counted = (nodeId: string, sums = { [field]: 0 }, minutesAgo = 0): World => ({
    metrics: { queryHostSystemFieldSums: [{ nodeId, sums }], queryLatestHostSystemFields: [{ nodeId, time: ago(minutesAgo), fields: {} }] },
  });
  return {
    rule,
    entity: "node-1",
    missing: {
      "the node is silent": {},
      "the node just went silent, so its count goes down": counted("node-1", undefined, 1),
      "only another node reports": counted("node-2"),
      "the node leaves this number out": counted("node-1", { other: 1 }),
    },
    good: counted("node-1"),
    outOnPurpose: { "in maintenance": maintenance, "removed": removed },
  };
};
const silentCase = (rule: string): Case => ({
  rule,
  entity: "node-1",
  missing: { "nothing for over 24 hours": {}, "still silent": { metrics: { queryLastWriteByTag: [{ tagValue: "node-1", lastSeen: ago(60) }] } } },
  good: { metrics: { queryLastWriteByTag: [{ tagValue: "node-1", lastSeen: ago(0) }] } },
  outOnPurpose: { "in maintenance": maintenance, "removed": removed, "switched off": { obsNodes: [node({ status: "disabled" })], ingestNodes: [node({ status: "disabled" })] } },
});
const vmNumberCase = (rule: string): Case => ({
  rule,
  entity: "pve1:100",
  missing: {
    "the VM is no longer reported": vm([]),
    "the VM went quiet": vm([guest({ time: ago(30) })]),
    "its host is unreachable": vm([guest()], [pve({ time: ago(30) })]),
    "the number is left out": vm([guest({ fields: {} })]),
  },
  good: vm([guest()]),
  outOnPurpose: { "the VM is off": vm([guest({ status: "stopped" })]), "the rule is switched off for it": vm([], [pve()], []), "no longer one of ours": vm([guest({ tags: [] })]) },
});
const hostCase = (rule: string): Case => ({
  rule,
  entity: "pve1",
  missing: { "the host is no longer reported": vm([], []), "the host went quiet": vm([], [pve({ time: ago(30) })]) },
  good: vm([], [pve()]),
});
const backupVmCase = (rule: string, missing: Record<string, World> = {}): Case => ({
  rule,
  entity: "100",
  missing: { "nothing mentions the VM": { backups: backups([{ id: "108", hoursAgo: 2 }]) }, "no poll was saved": {}, ...missing },
  good: { backups: backups([{ id: "100", hoursAgo: 2 }]) },
});
/** Still in a backup job, but none of its backups are left. */
const noBackupsLeft = { "its last backup is gone": { backups: backups([{ id: "108", hoursAgo: 2 }], { alsoInJob: [100] }) } };

const CASES: Case[] = [
  obsCase("gpu.temp_high", { gpu_temp_c: 40 }),
  obsCase("gpu.temp_crit", { gpu_temp_c: 40 }),
  obsCase("gpu.vram_headroom", { vram_used_mb: 1, vram_total_mb: 100 }),
  obsCase("gpu.nvenc_fps_low", { nvenc_sessions: 1, nvenc_avg_fps: 60 }),
  // An idle encoder has no frame rate to judge.
  obsCase("gpu.nvenc_fps_low", { nvenc_sessions: 0 }),
  obsCase("gpu.encoder_util_high", { encoder_util_pct: 5 }),
  obsCase("gpu.nvenc_capacity", { nvenc_sessions: 1, max_encoder_sessions: 8 }),
  obsCase("obs.node_cpu", { cpu_pct: 5 }),
  obsCase("obs.node_ram", { ram_used_mb: 1, ram_total_mb: 100 }),
  obsCase("obs.disk_full", { disk_used_pct: 5 }),
  {
    rule: "obs.capacity_full",
    entity: "",
    missing: { "no node reports": {} },
    good: obs({ running_instance_count: 1, max_instances: 8 }),
    outOnPurpose: { "the whole fleet is in maintenance": maintenance },
  },
  silentCase("obs.node_silent"),
  silentCase("ingest.node_silent"),
  ingestCase("ingest.host_cpu", { cpu_pct: 5 }),
  ingestCase("ingest.host_mem", { mem_used_mb: 1, mem_total_mb: 100 }),
  ingestCase("ingest.bandwidth", { rx_bytes_per_sec: 1, tx_bytes_per_sec: 1 }),
  ingestCase("ingest.disk_full", { disk_used_pct: 5 }),
  clockCase("ingest.clock_drift", "ingest_clock_drift_ppm_max"),
  clockCase("ingest.clock_error", "ingest_clock_error_ms_max"),
  countCase("ingest.sessions_refused_full", "ingest_sessions_refused_full"),
  countCase("ingest.lookup_failures", "ingest_lookup_failures"),
  {
    rule: "api.service_silent",
    entity: "rest-api",
    missing: { "no request for over 24 hours and it doesn't answer": { probes: { "rest-api": false } } },
    // Without traffic only the probe can say that it is back.
    good: { probes: { "rest-api": true } },
  },
  {
    rule: "eventsub.disconnected",
    entity: "bot#3",
    missing: {
      "the shard wrote nothing for over 24 hours": {},
      "its last heartbeat is old": { metrics: { queryEventsubShardLatest: [beat(600)] } },
      "only another shard writes": { metrics: { queryEventsubConnectionLatest: [{ service: "bot", shardId: "4", event: "connected", time: ago(5) }] } },
    },
    good: { metrics: { queryEventsubConnectionLatest: [{ service: "bot", shardId: "3", event: "connected", time: ago(5) }] } },
  },
  {
    rule: "eventsub.disconnected",
    entity: "bot#*",
    missing: { "no shard wrote anything": {} },
    // It connected more than a day ago, so only the heartbeats still say so.
    good: { metrics: { queryEventsubShardLatest: [beat(0)] } },
  },
  {
    rule: "eventsub.heartbeat_stale",
    entity: "bot#3",
    missing: { "no heartbeat for over 24 hours": {}, "only another shard lives": { metrics: { queryEventsubShardLatest: [beat(0, { shardId: "4" })] } } },
    good: { metrics: { queryEventsubShardLatest: [beat(0)] } },
  },
  {
    rule: "eventsub.shards_degraded",
    entity: "bot",
    missing: { "no shard lives": {}, "every heartbeat is old": { metrics: { queryEventsubShardLatest: [beat(600)] } } },
    good: { metrics: { queryEventsubShardLatest: [beat(0)] } },
  },
  {
    rule: "cms.scheduler_silent",
    entity: "",
    missing: { "no run for over 24 hours": {} },
    good: { metrics: { queryLastWriteByTag: [{ tagValue: "cms-scheduler", lastSeen: ago(1) }] } },
  },
  {
    rule: "vm.down",
    entity: "pve1:100",
    missing: { "the VM is no longer reported": vm([]), "its host is unreachable": vm([guest()], [pve({ time: ago(30) })]) },
    good: vm([guest()]),
    outOnPurpose: { "the rule is switched off for it": vm([], [pve()], []) },
  },
  vmNumberCase("vm.cpu_high"),
  vmNumberCase("vm.mem_high"),
  vmNumberCase("vm.io_pressure_high"),
  hostCase("vm.host_cpu_high"),
  hostCase("vm.host_mem_high"),
  { rule: "vm.host_unreachable", entity: "pve1", missing: { "nothing for over an hour": vm([], []) }, good: vm([], [pve()]) },
  {
    rule: "vm.storage_high",
    entity: "pve1:local",
    missing: {
      "the storage is no longer reported": { metrics: { queryLatestProxmoxNodes: [pve()] } },
      "the storage is offline": { metrics: { queryLatestProxmoxNodes: [pve()], queryProxmoxStorages: [storage({ active: false })] } },
      "its host is unreachable": { metrics: { queryLatestProxmoxNodes: [pve({ time: ago(30) })], queryProxmoxStorages: [storage()] } },
    },
    good: { metrics: { queryLatestProxmoxNodes: [pve()], queryProxmoxStorages: [storage()] } },
    outOnPurpose: { "switched off in Proxmox": { metrics: { queryLatestProxmoxNodes: [pve()], queryProxmoxStorages: [storage({ enabled: false, active: false })] } } },
  },
  {
    rule: "app.down",
    entity: "prod:rest-api",
    missing: { "Docker removed its last container": { metrics: { ...telegraf, queryAppContainers: [otherApp] } }, "Telegraf is silent": {} },
    good: { metrics: { ...telegraf, queryAppContainers: [container(), otherApp] } },
    outOnPurpose: { "scaled to zero": { metrics: { ...telegraf, queryAppContainers: [otherApp], queryAppTasks: [{ key: "prod:rest-api", desired: 0 }] } } },
  },
  {
    rule: "app.errors",
    entity: "prod:web-admin",
    missing: {
      "Traefik counts nothing for the site": { metrics: { ...telegraf, queryAppContainers: [site] } },
      "Telegraf is silent": {},
    },
    good: { metrics: { ...telegraf, queryAppContainers: [site], queryTraefikStatusCounts: [{ key: "prod:web-admin", app: "web-admin", env: "prod", code: "200", count: 40 }] } },
  },
  {
    rule: "app.slow",
    entity: "prod:web-admin",
    missing: {
      "Traefik counts nothing for the site": { metrics: { ...telegraf, queryAppContainers: [site] } },
      "Traefik no longer has the 1.2 s step": {
        metrics: { ...telegraf, queryAppContainers: [site], queryTraefikSpeedCounts: new Map([["prod:web-admin", { "1": 40, "+Inf": 40 }]]) },
      },
      "Telegraf is silent": {},
    },
    good: { metrics: { ...telegraf, queryAppContainers: [site], queryTraefikSpeedCounts: new Map([["prod:web-admin", { "1.2": 40, "+Inf": 40 }]]) } },
  },
  {
    rule: "job.stopped",
    entity: "asset-reconciler",
    missing: { "no job reports": {} },
    good: { metrics: { queryJobStatus: [jobStatus("asset-reconciler", 10)] } },
    outOnPurpose: { "the job is switched off": { metrics: { queryJobStatus: [jobStatus("social-stats", 10)] } } },
  },
  {
    rule: "app.memory_high",
    entity: "prod:rest-api",
    missing: { "the app reports no memory": { metrics: { ...telegraf, queryAppSnapshot: [memory("ws-server")] } } },
    good: { metrics: { ...telegraf, queryAppSnapshot: [memory("rest-api")] } },
  },
  ...["server.cpu_high", "server.mem_high", "server.disk_high"].map((rule): Case => ({
    rule,
    entity: "dokploy",
    missing: { "Telegraf is silent": {} },
    good: { metrics: { ...telegraf, queryServerSnapshot: { cpuPct: 1, memUsedPct: 1, diskUsedPct: 1 } } },
  })),
  {
    rule: "server.telegraf_silent",
    entity: "dokploy",
    missing: { "nothing for over 24 hours": {} },
    good: { metrics: { ...telegraf, queryAppContainers: [container()] } },
  },
  {
    rule: "server.telegraf_silent",
    entity: "dokploy:containers",
    missing: { "the server is silent too": {} },
    good: { metrics: { ...telegraf, queryAppContainers: [container()] } },
  },
  backupVmCase("backup.vm_stale", noBackupsLeft),
  backupVmCase("backup.vm_missing"),
  {
    rule: "backup.vm_missing",
    entity: "100",
    missing: { "PBS was never read": { backups: backups([], { pbs: false }) } },
    good: { backups: backups([{ id: "100", hoursAgo: 2 }]) },
  },
  backupVmCase("backup.vm_failed", noBackupsLeft),
  backupVmCase("backup.verify_failed", noBackupsLeft),
  {
    rule: "backup.size_drop",
    entity: "100",
    missing: {
      "PBS was never read": { backups: backups([], { pbs: false }) },
      "the newest backup has no size": { backups: backups([{ id: "100", hoursAgo: 2, sizeBytes: null }, ...[26, 50, 74].map((hoursAgo) => ({ id: "100", hoursAgo }))]) },
      "too few earlier backups are left": { backups: backups([2, 26, 50].map((hoursAgo) => ({ id: "100", hoursAgo }))) },
      ...noBackupsLeft,
    },
    good: { backups: backups([2, 26, 50, 74].map((hoursAgo) => ({ id: "100", hoursAgo }))) },
  },
  backupVmCase("backup.job_disabled"),
  // The job is on again, whatever is left of the backups.
  { rule: "backup.job_disabled", entity: "100", missing: {}, good: noBackupsLeft["its last backup is gone"] },
  {
    rule: "backup.vm_not_in_job",
    entity: "pve1:100",
    missing: {
      "Proxmox no longer reports the VM": { ...vm([]), backups: backups([]) },
      "the jobs of its host were never read": vm([guest()]),
    },
    good: { ...vm([guest()]), backups: backups([], { alsoInJob: [100] }) },
    outOnPurpose: { "it lost its tag": { ...vm([guest({ tags: [] })]), backups: backups([]) } },
  },
  {
    rule: "backup.datastore_usage",
    entity: "nas",
    missing: { "PBS was never read": { backups: backups([], { pbs: false }) } },
    good: { backups: backups([]) },
  },
  {
    rule: "backup.pbs_jobs",
    entity: "gc:nas",
    missing: { "PBS was never read": { backups: backups([], { pbs: false }) } },
    good: { backups: backups([]) },
  },
  {
    rule: "probe.discord_disconnected",
    entity: "discord-bot",
    missing: { "the bot doesn't answer": { probes: { "discord-bot": false } }, "its answer doesn't say": { probes: { "discord-bot": true } } },
    good: { probes: { "discord-bot": "ready" } },
    outOnPurpose: { "it isn't probed": {} },
  },
  {
    rule: "probe.app_not_ready",
    entity: "site",
    missing: { "the app doesn't answer": { probes: { "site:ready": false } }, "its answer doesn't say": { probes: { "site:ready": true } } },
    good: { probes: { "site:ready": "ready" } },
    outOnPurpose: { "it isn't probed": {} },
  },
  {
    rule: "probe.ssl_expiry",
    entity: "a.example",
    missing: { "no certificate was read yet": {}, "only another one was read": { certs: [{ hostname: "b.example", daysRemaining: 80 }] } },
    good: { certs: [{ hostname: "a.example", daysRemaining: 80 }] },
  },
  {
    rule: "probe.domain_expiry",
    entity: "streamwizard.org",
    missing: { "the registry didn't answer yet": {} },
    good: { domains: [{ hostname: "streamwizard.org", daysRemaining: 300 }] },
  },
];

beforeEach(() => {
  process.env.INFLUXDB_ORG = "streamwizard-prod";
});

describe.each(CASES)("$rule ($entity)", ({ rule, entity, missing, good, outOnPurpose = {} }) => {
  test.each(Object.entries(missing))("stays open: %s", async (_why, world) => {
    expect(await afterPass(rule, entity, world)).toBe("open");
  });

  test("closes on good data", async () => {
    expect(await afterPass(rule, entity, good)).toBe("closed");
  });

  for (const [why, world] of Object.entries(outOnPurpose)) {
    test(`closes when it is out on purpose: ${why}`, async () => {
      expect(await afterPass(rule, entity, world)).toBe("closed");
    });
  }
});

/**
 * Rules for which nothing in the window is the good news (they count events or
 * look at what is live now), or that throw on missing data themselves.
 */
const NO_DATA_IS_NORMAL = [
  "api.5xx_rate",
  "api.p95_latency",
  "app.crash",
  "app.oom_kill",
  "app.restart_loop",
  "app.unhealthy",
  "app.watch_staging",
  "backup.source_unreachable",
  "cms.refresh_missed",
  "db.query_error_rate",
  "eventsub.silence",
  "ingest.stream_stall",
  "mesh.down",
  "meta.pipeline_silent",
  "obs.capacity_full",
  "obs.instance_crash",
  "obs.instance_crash_loop",
  "probe.fail",
  "probe.node_unreachable",
  "sentry.errors_refused",
  "server.oom_kill",
  "stream.congestion",
  "stream.dropped_frames",
  "stream.reconnect_loop",
  "supabase.scrape_silent",
  "twitch.error_rate",
  "twitch.rate_limit_low",
  "ws.auth_failure_spike",
  "ws.message_drops",
];

test("every rule says what missing data means", () => {
  const silentAboutIt = buildRules()
    .filter((rule) => !rule.withoutData)
    .map((rule) => rule.id);
  expect(silentAboutIt.sort()).toEqual(NO_DATA_IS_NORMAL);
});

test.each([
  [31, undefined],
  [29, "warn"],
  [6, "crit"],
] as const)("a domain name with %d days left: %p", async (daysRemaining, severity) => {
  const rule = buildRules().find((r) => r.id === "probe.domain_expiry")!;
  const breaches = await rule.evaluate(contextOf({ domains: [{ hostname: "streamwizard.org", daysRemaining }] }));
  expect(breaches[0]?.severity).toBe(severity);
});
