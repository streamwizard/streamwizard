import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/core";
import { z } from "zod";
import { supabase as supabaseAdmin } from "@repo/supabase";
import {
  fetchAlertTickSnapshot,
  persistAlertTick,
  type AlertEventInsert,
  type AlertState,
  type AlertStateUpsert,
} from "@repo/supabase/queries/alerts/alerts";
import { alertConfig } from "./config";
import { shouldReportError } from "./error-reports";
import { homeEnv } from "./home-env";
import { queryLatestObsNodeFields, queryLatestHostSystemFields, queryNodesReportingHealth, trackProbeResult } from "@repo/metrics";
import { buildRules } from "./rules";
import { appEntityLabel } from "./rules/apps";
import { proxmoxGuestName } from "./rules/proxmox";
import { NoDataError } from "./rules/no-data";
import { runProbes } from "./probes";
import { applyDelivery, computeTransitions } from "./state";
import { dispatchNotifications, resolveRoute, type EnvRoute } from "./notify";
import { UnsavedChanges } from "./unsaved-changes";
import type {
  AlertNotification,
  AlertRule,
  Breach,
  Env,
  EnvContext,
  ProbeResult,
  Registry,
  RuleOverrides,
} from "./types";

const LOCK_NAME = "alert-worker";
// Above the worst legitimate check (10s probes + 15s rule timeout + persistence)
// so it is never stolen; low enough that a crashed pass only blocks a couple of
// 15s ticks. Sending can outlast it: what is owed is written down first, and
// another worker leaves that alone for NOTIFY_RETRY_INTERVAL_MS (state.ts).
const LOCK_TTL_SECONDS = 35;
const RULE_TIMEOUT_MS = 15_000;
/** Comes before the probes, so it has to stay short. */
const NODE_LOOKUP_TIMEOUT_MS = 3_000;

export interface EnvTickSummary {
  env: Env;
  rulesEvaluated: number;
  ruleErrors: number;
  breaches: number;
  fired: number;
  resolved: number;
  notifyFailures: number;
  durationMs: number;
}

export interface TickSummary {
  skipped: boolean;
  reason?: string;
  envs: EnvTickSummary[];
  durationMs: number;
}

// Env resolution lives in ./home-env — web-admin re-exports it for the
// layout badge, so the UI can never disagree with what the engine evaluates.

/** Services that write http_request. The web apps don't: the probes say whether
 * they are up, and Traefik how they answer (rules/websites.ts). */
const EXPECTED_HTTP_SERVICES = ["rest-api", "ws-server"];

// ── Tick snapshot ────────────────────────────────────────────────────────────
// Everything the pass needs arrives in one RPC payload (lock + registry +
// configs + previous state — see the alert_worker_tick_rpcs migration). The
// shape is validated here at the boundary: the dangerous failure mode is a
// malformed payload being swallowed by a catch and quietly emptying the
// registry, leaving the worker looking healthy while alerting on nothing.
// A validation failure is treated exactly like the RPC failing — fail open.

const snapshotNodeSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  maintenance: z.boolean(),
  created_at: z.string(),
  api_url: z.string().nullish(),
  tailscale_ip: z.string().nullish(),
  nic_capacity_mbps: z.number().positive().nullish(),
});

const tickSnapshotSchema = z.object({
  locked: z.literal(true),
  obs_nodes: z.array(snapshotNodeSchema),
  ingest_nodes: z.array(snapshotNodeSchema),
  live_ingest_sessions: z.array(z.object({ id: z.string(), started_at: z.string() })),
  any_channel_live: z.boolean(),
  rule_configs: z.array(
    z.object({
      rule_id: z.string(),
      enabled: z.boolean(),
      warn: z.number().nullable(),
      crit: z.number().nullable(),
      for_ticks: z.number().nullable(),
      envs: z.array(z.string()).nullable(),
    }),
  ),
  notification_config: z
    .object({
      discord_channel_id: z.string().nullable(),
      discord_target: z.string(),
      discord_severity: z.string(),
      telegram_chat_id: z.string().nullable(),
      telegram_severity: z.string(),
    })
    .nullable(),
  alert_states: z.array(
    z.object({
      id: z.string(),
      rule_id: z.string(),
      env: z.string(),
      entity_id: z.string(),
      status: z.string(),
      severity: z.string().nullable(),
      consecutive_breaches: z.number(),
      first_fired_at: z.string().nullable(),
      last_notified_at: z.string().nullable(),
      silenced_until: z.string().nullable(),
      notify_failed: z.boolean(),
      last_value: z.number().nullable(),
      message: z.string().nullable(),
      updated_at: z.string(),
    }),
  ),
  // Defaults to [] so the worker still parses a database that hasn't run
  // 20260929150100_alert_snapshot_proxmox yet.
  proxmox_vm_alert_settings: z
    .array(z.object({ host: z.string(), vmid: z.number(), rules: z.array(z.string()) }))
    .default([]),
});

type TickSnapshot = z.infer<typeof tickSnapshotSchema>;

const notLockedSchema = z.object({ locked: z.literal(false) });

/** "not-locked" is the contested-lock miniature payload — the server skips
 * building the registry when the pass won't run anyway. Anything else must
 * be a full, well-formed snapshot or this throws. */
export function parseTickSnapshot(raw: unknown): TickSnapshot | "not-locked" {
  if (notLockedSchema.safeParse(raw).success) return "not-locked";
  return tickSnapshotSchema.parse(raw);
}

export function registryFromSnapshot(snapshot: TickSnapshot): Registry {
  return {
    obsNodes: snapshot.obs_nodes.map((n) => ({
      id: n.id,
      name: n.name,
      status: n.status,
      maintenance: n.maintenance,
      createdAt: n.created_at,
      apiUrl: n.api_url ?? null,
    })),
    ingestNodes: snapshot.ingest_nodes.map((n) => ({
      id: n.id,
      name: n.name,
      status: n.status,
      maintenance: n.maintenance,
      createdAt: n.created_at,
      tailscaleIp: n.tailscale_ip ?? null,
      nicCapacityMbps: n.nic_capacity_mbps ?? null,
    })),
    services: EXPECTED_HTTP_SERVICES,
    liveIngestSessions: snapshot.live_ingest_sessions.map((s) => ({
      sessionId: s.id,
      startedAt: s.started_at,
    })),
    anyChannelLive: snapshot.any_channel_live,
    proxmoxVmAlertSettings: snapshot.proxmox_vm_alert_settings,
  };
}

export function overridesFromSnapshot(snapshot: TickSnapshot): RuleOverrides {
  return Object.fromEntries(
    snapshot.rule_configs.map((row) => [
      row.rule_id,
      {
        enabled: row.enabled,
        warn: row.warn,
        crit: row.crit,
        forTicks: row.for_ticks,
        envs: row.envs as Env[] | null,
      },
    ]),
  );
}

// In-memory fallback so a Supabase outage degrades alerting instead of
// killing it: the mirror is refreshed on every successful read/write and
// used when Supabase throws. Dedup state survives within the process only —
// after a deploy mid-outage, alerts may re-fire once. Acceptable.
const stateMirror = new Map<Env, Map<string, AlertState>>();

// The last good snapshot. When one fails, the pass keeps watching the nodes
// and VMs from this one, with the admin's rule settings and channels.
let lastSnapshot: TickSnapshot | null = null;

// What changed while the database could not be written, saved by the next
// pass that can.
const unsavedChanges = new UnsavedChanges();

// The ingest nodes that report their own health, from the last time InfluxDB
// answered.
let healthReporters: ReadonlySet<string> = new Set();

// Last snapshot summary logged, so a tick only logs when it changes.
let lastSnapshotLine: string | null = null;

/** Tests only: forget what earlier passes left behind. */
export function resetEngineState(): void {
  stateMirror.clear();
  unsavedChanges.clear();
  lastSnapshot = null;
  healthReporters = new Set();
  lastSnapshotLine = null;
}

function mirrorKey(row: { rule_id: string; entity_id?: string | null }): string {
  return `${row.rule_id} ${row.entity_id ?? ""}`;
}

/** Returns the full rows as the mirror now holds them. */
function updateMirror(alertEnv: Env, upserts: AlertStateUpsert[], now: Date): AlertState[] {
  const envMirror = stateMirror.get(alertEnv) ?? new Map<string, AlertState>();
  const rows = upserts.map((up): AlertState => {
    const prev = envMirror.get(mirrorKey(up));
    return {
      id: prev?.id ?? randomUUID(),
      rule_id: up.rule_id,
      env: up.env,
      entity_id: up.entity_id ?? "",
      status: up.status ?? "ok",
      severity: up.severity ?? null,
      consecutive_breaches: up.consecutive_breaches ?? 0,
      first_fired_at: up.first_fired_at ?? null,
      last_notified_at: up.last_notified_at ?? null,
      silenced_until: up.silenced_until ?? null,
      notify_failed: up.notify_failed ?? false,
      last_value: up.last_value ?? null,
      message: up.message ?? null,
      updated_at: now.toISOString(),
    };
  });
  for (const row of rows) envMirror.set(mirrorKey(row), row);
  stateMirror.set(alertEnv, envMirror);
  return rows;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

/** The ingest nodes that report their own health, so nothing probes them. When
 * InfluxDB doesn't answer, the last answer counts. Without one every node is
 * probed: a warning too many is better than a node nobody watches. */
async function readHealthReporters(alertEnv: Env, registry: Registry, now: Date): Promise<ReadonlySet<string>> {
  if (registry.ingestNodes.length === 0) return healthReporters;
  try {
    healthReporters = new Set(await withTimeout(queryNodesReportingHealth("24h"), NODE_LOOKUP_TIMEOUT_MS, "node lookup"));
  } catch (err) {
    if (shouldReportError(alertEnv, "node-lookup", err, now.getTime())) {
      Sentry.captureException(err, { tags: { alertEnv, stage: "node-lookup" } });
    }
  }
  return healthReporters;
}

/** Node entity ids are registry uuids; give notifications the node's name,
 * address, and last-known resource stats so a Discord alert reads like a
 * status card instead of a bare uuid. Fail-soft: stats lookups must never
 * block the notification itself. */
async function enrichNodeNotifications(
  notifications: AlertNotification[],
  registry: Registry,
): Promise<void> {
  // vm.* VM rules key on "<host>:<vmid>"; the rules recorded each guest's
  // name while evaluating, so no extra lookup. Host rules key on the bare host
  // name and keep the plain Entity field.
  for (const n of notifications) {
    // app.* rules key on "<env>:<app>".
    if (n.ruleId.startsWith("app.")) n.entityLabel = appEntityLabel(n.entityId);
    if (!n.ruleId.startsWith("vm.")) continue;
    const vm = proxmoxGuestName(n.entityId);
    if (!vm) continue;
    n.entityLabel = vm.name;
    n.node = { kind: "vm", name: vm.name, host: vm.host };
  }

  const findNode = (entityId: string) => {
    const obs = registry.obsNodes.find((x) => x.id === entityId);
    if (obs) return { kind: "obs" as const, name: obs.name, address: obs.apiUrl ?? undefined };
    const ingest = registry.ingestNodes.find((x) => x.id === entityId);
    if (ingest) return { kind: "ingest" as const, name: ingest.name, address: ingest.tailscaleIp ?? undefined };
    return undefined;
  };

  const nodeTargets = notifications
    .map((n) => ({ n, node: n.entityId ? findNode(n.entityId) : undefined }))
    .filter((t): t is { n: AlertNotification; node: NonNullable<ReturnType<typeof findNode>> } => !!t.node);
  if (nodeTargets.length === 0) return;

  // Last samples within the hour — a node that just went silent still shows
  // what it looked like right before it disappeared.
  let obsFields = new Map<string, Record<string, number>>();
  let hostFields = new Map<string, Record<string, number>>();
  try {
    const [obs, hosts] = await Promise.all([
      queryLatestObsNodeFields("1h"),
      queryLatestHostSystemFields("1h"),
    ]);
    obsFields = new Map(obs.map((x) => [x.nodeId, x.fields]));
    hostFields = new Map(hosts.map((x) => [x.nodeId, x.fields]));
  } catch (err) {
    Sentry.captureException(err, { tags: { stage: "notification-enrichment" } });
  }

  for (const { n, node } of nodeTargets) {
    n.entityLabel = node.address ? `${node.name} (${node.address})` : node.name;
    const f = (node.kind === "obs" ? obsFields : hostFields).get(n.entityId);
    n.node = {
      ...node,
      stats: f
        ? {
            cpuPct: f.cpu_pct,
            memUsedMb: node.kind === "obs" ? f.ram_used_mb : f.mem_used_mb,
            memTotalMb: node.kind === "obs" ? f.ram_total_mb : f.mem_total_mb,
            diskPct: f.disk_used_pct,
            bandwidthMbps:
              node.kind === "ingest" && (f.rx_bytes_per_sec !== undefined || f.tx_bytes_per_sec !== undefined)
                ? (((f.rx_bytes_per_sec ?? 0) + (f.tx_bytes_per_sec ?? 0)) * 8) / 1_000_000
                : undefined,
            gpuTempC: f.gpu_temp_c,
            vramUsedMb: f.vram_used_mb,
            vramTotalMb: f.vram_total_mb,
            runningInstances: f.running_instance_count,
            maxInstances: f.max_instances,
          }
        : undefined,
    };
  }
}

// A fully-down node trips two rules at once: its *_silent absence rule (crit,
// the authoritative "node is gone" signal) and probe.node_unreachable (warn,
// the health-endpoint probe). They answer different questions — the probe
// still fires on its own when a node serves metrics but its health endpoint is
// down — but for a plain node-down they're redundant. Drop the probe breach
// while the node is owned by the crit silence path so an operator gets one
// crit alert, not a warn+crit pair. probe.node_unreachable's forTicks is tuned
// above the silence threshold (see rules.ts) so the probe can't reach its fire
// threshold before this gate engages, which is what keeps it from firing a
// warn and then resolving it seconds later.
//
// The same goes for ingest.stream_stall: a node that is gone leaves its
// sessions open with nothing flowing. One that already fired stays, or it
// would say "resolved" while the stream is still gone.
const NODE_SILENT_RULE_IDS = ["ingest.node_silent", "obs.node_silent"] as const;

export function suppressRedundantNodeAlerts(
  breachesByRule: Map<string, Breach[]>,
  prev: AlertState[],
  registry: Registry,
): void {
  // Node ids whose silence rule is breaching this tick or already firing.
  const downNodeIds = new Set<string>();
  for (const ruleId of NODE_SILENT_RULE_IDS) {
    for (const b of breachesByRule.get(ruleId) ?? []) downNodeIds.add(b.entityId);
  }
  for (const s of prev) {
    if ((NODE_SILENT_RULE_IDS as readonly string[]).includes(s.rule_id) && s.status === "firing") {
      downNodeIds.add(s.entity_id);
    }
  }
  if (downNodeIds.size === 0) return;

  const dropOnDownNodes = (ruleId: string, nodeIdOf: (breach: Breach) => string | undefined) => {
    const breaches = breachesByRule.get(ruleId);
    if (!breaches) return;
    const kept = breaches.filter((b) => {
      const nodeId = nodeIdOf(b);
      return !(nodeId && downNodeIds.has(nodeId));
    });
    if (kept.length === 0) breachesByRule.delete(ruleId);
    else breachesByRule.set(ruleId, kept);
  };

  // Probe ids are `ingest-node:<name>` / `obs-node:<name>`; the silence rules
  // key on the node uuid, so map probe id back to node id via the registry.
  const nodeIdByProbeId = new Map<string, string>();
  for (const n of registry.ingestNodes) nodeIdByProbeId.set(`ingest-node:${n.name}`, n.id);
  for (const n of registry.obsNodes) nodeIdByProbeId.set(`obs-node:${n.name}`, n.id);
  dropOnDownNodes("probe.node_unreachable", (b) => nodeIdByProbeId.get(b.entityId));

  const firingStalls = new Set(prev.filter((s) => s.rule_id === "ingest.stream_stall" && s.status === "firing").map((s) => s.entity_id));
  dropOnDownNodes("ingest.stream_stall", (b) => (firingStalls.has(b.entityId) ? undefined : b.nodeId));
}

/** What the pass carries from the snapshot phase into evaluation: previous
 * state, whether Supabase answered (and therefore whether to persist), the
 * derived supabase probe result, and the lease to release. */
interface TickContext {
  prev: AlertState[];
  supabaseHealthy: boolean;
  supabaseProbe: ProbeResult;
  lockName: string | null;
  owner: string;
}

async function evaluateEnv(
  alertEnv: Env,
  registry: Registry,
  now: Date,
  overrides: RuleOverrides,
  notifyRoute: EnvRoute,
  tick: TickContext,
): Promise<EnvTickSummary> {
  const started = performance.now();
  // Disabled rules skip evaluation but stay in the state machine (zero
  // breaches), so a firing alert resolves cleanly when its rule is turned off.
  const rules = buildRules(overrides).filter((r) => !r.envs || r.envs.includes(alertEnv));
  const activeRules = rules.filter((r) => r.enabled !== false);

  const probeResults = await runProbes(alertEnv, registry, await readHealthReporters(alertEnv, registry, now));
  // The supabase probe is derived from the snapshot RPC rather than an HTTP
  // target (see runEvaluationPass); injected here so probe rules see it
  // exactly as if runProbes had produced it. The id must stay "supabase".
  probeResults.set(tick.supabaseProbe.id, tick.supabaseProbe);
  // Kept for uptime over the last weeks. Batched and never throws, so it can't
  // hold up or break the pass.
  for (const result of probeResults.values()) trackProbeResult(result);
  const ctx: EnvContext = { env: alertEnv, now, supabase: supabaseAdmin, registry, probeResults };

  // Rules this pass can't answer: their alerts keep the state they had. Who
  // is live changes by the minute, so rules about that don't run on an older
  // snapshot.
  const unknownRuleIds = new Set<string>();
  const evaluatedRules = activeRules.filter((rule) => {
    if (tick.supabaseHealthy || !rule.needsFreshSnapshot) return true;
    unknownRuleIds.add(rule.id);
    return false;
  });

  const evaluate = async (rule: AlertRule) => {
    const open = tick.prev.filter((s) => s.rule_id === rule.id && s.status === "firing").map((s) => s.entity_id);
    const breaches = await rule.evaluate(ctx);
    return { breaches, withoutData: open.length > 0 ? ((await rule.withoutData?.(ctx, open)) ?? []) : [] };
  };

  // One broken query must never kill the whole tick.
  const evaluations = await Promise.allSettled(
    evaluatedRules.map((rule) => withTimeout(evaluate(rule), RULE_TIMEOUT_MS, `rule ${rule.id}`)),
  );
  const breachesByRule = new Map<string, Breach[]>();
  const withoutDataByRule = new Map<string, string[]>();
  let ruleErrors = 0;
  evaluations.forEach((result, i) => {
    const rule = evaluatedRules[i];
    if (!rule) return;
    if (result.status === "fulfilled") {
      const { breaches, withoutData } = result.value;
      if (breaches.length > 0) breachesByRule.set(rule.id, breaches);
      if (withoutData.length > 0) withoutDataByRule.set(rule.id, withoutData);
    } else {
      unknownRuleIds.add(rule.id);
      if (result.reason instanceof NoDataError) return;
      ruleErrors++;
      if (shouldReportError(alertEnv, rule.id, result.reason, now.getTime())) {
        Sentry.captureException(result.reason, { tags: { alertRule: rule.id, alertEnv } });
      }
    }
  });

  // Node-down dedup: needs both this tick's breaches and prev firing state.
  suppressRedundantNodeAlerts(breachesByRule, tick.prev, registry);

  const transitions = computeTransitions(alertEnv, tick.prev, breachesByRule, rules, now, unknownRuleIds, withoutDataByRule);
  const { upserts, notifications } = transitions;

  // Every message is written down as owed before it goes out, and ticked off
  // once a channel has it. A worker that stops halfway then sends only the rest.
  const owedRows = updateMirror(alertEnv, applyDelivery(transitions, notifications).states, now);
  let eventsSaved = false;
  let savingAsWeGo = tick.supabaseHealthy;
  const saveNow = async (rows: AlertState[], newEvents: AlertEventInsert[]) => {
    if (!savingAsWeGo) return;
    try {
      await persistAlertTick(supabaseAdmin, { states: rows, events: newEvents, lockName: null, owner: tick.owner });
    } catch (err) {
      // The rest of the pass doesn't wait for the database again: the write at
      // the end has everything.
      savingAsWeGo = false;
      Sentry.captureException(err, { tags: { alertEnv, stage: "persist-delivery" } });
    }
  };

  await enrichNodeNotifications(notifications, registry);

  const { failed } = await dispatchNotifications(notifications, notifyRoute, {
    beforeSending: async () => {
      await saveNow(owedRows, transitions.events);
      eventsSaved = savingAsWeGo;
    },
    onDelivered: (n) => {
      const delivered = upserts.filter((row) => row.rule_id === n.ruleId && (row.entity_id ?? "") === n.entityId);
      return saveNow(updateMirror(alertEnv, delivered, now), []);
    },
  });

  // Folded into this tick's own rows, so a pass that sends nothing writes
  // once. The mirror needs the outcome too: during an outage it is what the
  // next pass reads.
  const outcome = applyDelivery(eventsSaved ? { ...transitions, events: [] } : transitions, failed);
  const changedRows = updateMirror(alertEnv, outcome.states, now);
  const { states, events } = unsavedChanges.withPending(changedRows, outcome.events);

  // One write: state upsert + history events + lock release.
  // Skipped when the snapshot failed (nothing acquired, nothing reachable —
  // the changes wait for the next pass that can save), and when a lockless
  // tick has nothing to write, so an all-quiet pass costs zero write requests.
  let saved = false;
  if (tick.supabaseHealthy && (states.length > 0 || events.length > 0 || tick.lockName !== null)) {
    try {
      await persistAlertTick(supabaseAdmin, {
        states,
        events,
        lockName: tick.lockName,
        owner: tick.owner,
      });
      saved = true;
    } catch (err) {
      // The lease, if held, expires on its own within LOCK_TTL_SECONDS.
      Sentry.captureException(err, { tags: { alertEnv, stage: "persist-state" } });
    }
  }
  if (saved) unsavedChanges.clear();
  else unsavedChanges.add(changedRows, outcome.events, now);

  return {
    env: alertEnv,
    rulesEvaluated: evaluatedRules.length,
    ruleErrors,
    breaches: [...breachesByRule.values()].reduce((sum, b) => sum + b.length, 0),
    fired: notifications.filter((n) => n.kind === "fired").length,
    resolved: notifications.filter((n) => n.kind === "resolved").length,
    notifyFailures: failed.length,
    durationMs: Math.round(performance.now() - started),
  };
}

export async function runEvaluationPass(): Promise<TickSummary> {
  const started = performance.now();
  const now = new Date();
  const owner = randomUUID();
  const alertEnv = homeEnv();
  // The overlap lock rides the snapshot RPC, so keeping it costs zero extra
  // requests. ALERT_LOCK_ENABLED=false is the escape hatch; default on — it
  // guards against Dokploy accidentally scaling the worker to two replicas.
  const lockName = alertConfig.lockEnabled ? LOCK_NAME : null;

  let snapshot: TickSnapshot | null = null;
  let snapshotLatencyMs = 0;
  try {
    const raw = await fetchAlertTickSnapshot(supabaseAdmin, {
      env: alertEnv,
      lockName,
      lockTtlSeconds: LOCK_TTL_SECONDS,
      owner,
    });
    snapshotLatencyMs = performance.now() - started;
    const parsed = parseTickSnapshot(raw);
    if (parsed === "not-locked") {
      return { skipped: true, reason: "another evaluation pass holds the lock", envs: [], durationMs: 0 };
    }
    snapshot = parsed;
  } catch (err) {
    snapshotLatencyMs = performance.now() - started;
    Sentry.captureException(err, { tags: { stage: "tick-snapshot" } });
    // If the RPC succeeded but validation failed, the lease was acquired and
    // would block the next couple of ticks — release it best-effort. When the
    // RPC itself failed the function's transaction rolled back, so this
    // deletes nothing and its own failure is ignorable.
    if (lockName) {
      try {
        await persistAlertTick(supabaseAdmin, { states: [], events: [], lockName, owner });
      } catch {
        // The lease expires on its own within LOCK_TTL_SECONDS.
      }
    }
  }

  // Fail open on any snapshot failure: run the pass anyway, on the last good
  // snapshot and the mirrored state. Without one (the worker started during
  // the outage) that means an empty registry, code-default overrides and the
  // env-default notification route. A Supabase outage must never silence
  // alerting.
  const startedBlind = lastSnapshot === null;
  if (snapshot) lastSnapshot = snapshot;
  const known = snapshot ?? lastSnapshot;
  const registry: Registry = known
    ? registryFromSnapshot(known)
    : {
        obsNodes: [],
        ingestNodes: [],
        services: EXPECTED_HTTP_SERVICES,
        liveIngestSessions: [],
        anyChannelLive: false,
        proxmoxVmAlertSettings: [],
      };
  const overrides: RuleOverrides = known ? overridesFromSnapshot(known) : {};
  const notifyRoute = resolveRoute(alertEnv, known?.notification_config ?? null);
  const prev: AlertState[] = snapshot
    ? unsavedChanges.applyTo(snapshot.alert_states as AlertState[], startedBlind)
    : [...(stateMirror.get(alertEnv)?.values() ?? [])];
  if (snapshot) stateMirror.set(alertEnv, new Map(prev.map((s) => [mirrorKey(s), s])));

  // The counts are logged on purpose: a payload quietly emptying the registry
  // is exactly the failure the zod boundary exists to catch, and this line is
  // how a human notices if it ever slips through. Only when they change,
  // though — every 15s tick was ~80k identical lines a fortnight. A failed
  // snapshot is a warning so it reaches Sentry Logs.
  const snapshotLine = `[alerting] snapshot ok=${snapshot !== null} obs=${registry.obsNodes.length} ingest=${registry.ingestNodes.length} vm_settings=${registry.proxmoxVmAlertSettings.length} states=${prev.length}`;
  if (snapshotLine !== lastSnapshotLine) {
    if (snapshot) console.log(snapshotLine);
    else console.warn(snapshotLine);
    lastSnapshotLine = snapshotLine;
  }

  // The old /rest/v1/ HTTP probe sent no apikey, always got a 401, and
  // okBelowStatus scored that healthy — it would have reported green through
  // a total Postgres outage. The snapshot RPC already proves gateway +
  // PostgREST + Postgres + schema, so the probe result derives from it. The
  // id "supabase" must stay identical or alert_state entity ids change and
  // the probe alert resolves-then-refires across the deploy.
  const supabaseProbe: ProbeResult = snapshot
    ? { id: "supabase", ok: true, latencyMs: snapshotLatencyMs }
    : { id: "supabase", ok: false, error: "tick snapshot RPC failed", latencyMs: snapshotLatencyMs };

  const summary = await evaluateEnv(alertEnv, registry, now, overrides, notifyRoute, {
    prev,
    supabaseHealthy: snapshot !== null,
    supabaseProbe,
    lockName: snapshot ? lockName : null,
    owner,
  });
  return { skipped: false, envs: [summary], durationMs: Math.round(performance.now() - started) };
}
