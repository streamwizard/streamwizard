import {
  queryLatestObsNodeFields,
  queryLatestHostSystemFields,
  queryHostSystemFieldSums,
  queryIngestStreamActivity,
  queryHttpErrorRateByService,
  queryHttpP95ByService,
  queryLastWriteByTag,
  queryBucketPointCount,
  queryObsInstanceEvents,
  queryWsEventTotal,
  queryDbQueryErrorRate,
  queryEventsubLastEvent,
  querySupabaseDbCpuPct,
  querySupabaseDbDiskPct,
  querySupabaseDbConnections,
  querySupabaseMaxConnections,
  querySupabaseLastScrape,
  type PlatformPoint,
  type Measurement,
} from "@repo/metrics";
import type { AlertRule, Breach, Env, EnvContext, RegistryNode, RuleKnob, RuleOverrides, Severity } from "../types";
import { NoDataError } from "./no-data";
import { INGEST_COUNTER_WINDOW, NODE_SILENT_AFTER_MS } from "./thresholds";

/** Rule constructors shared by every rule group: they apply admin overrides,
 *  attach catalog metadata, and turn a fetch+compare into an AlertRule. */

export interface ThresholdSample {
  entityId: string;
  /** undefined = the number is missing, so an open alert stays open. null =
   * nothing to judge (an idle encoder, a VM that is off), so it closes. */
  value: number | null | undefined;
}

/** Is this a number a rule can judge? */
export const hasNumber = (value: number | null | undefined): value is number => value != null && !Number.isNaN(value);

export function thresholdRule(
  opts: {
    id: string;
    title: string;
    forTicks: number;
    envs?: Env[];
    fetch: (ctx: EnvContext) => Promise<ThresholdSample[]>;
    /** false for an entity that is left out on purpose (a node in maintenance),
     * so its alert closes although no number arrives. Default: always true. */
    watched?: (ctx: EnvContext, entityId: string) => boolean;
    warn?: number;
    crit?: number;
    direction?: "above" | "below";
    /** Unit label for the rules UI (e.g. "%", "°C", "ms"). */
    unit?: string;
    /** false = thresholds are structural (not meaningful to edit) — the UI
     * hides them and overrides are ignored. */
    tunable?: boolean;
    /** Code default for enabled; an alert_rule_config row still wins. */
    enabled?: boolean;
    format: (entityId: string, value: number, t: { warn?: number; crit?: number }) => string;
  },
  overrides: RuleOverrides,
): AlertRule {
  const o = overrides[opts.id] ?? {};
  const direction = opts.direction ?? "above";
  const tunable = opts.tunable ?? true;
  const warn = (tunable ? o.warn : null) ?? opts.warn;
  const crit = (tunable ? o.crit : null) ?? opts.crit;
  const t = { warn, crit };
  const fetch = perTick(opts.fetch);
  return {
    id: opts.id,
    title: opts.title,
    envs: o.envs ?? opts.envs,
    forTicks: o.forTicks ?? opts.forTicks,
    enabled: o.enabled ?? opts.enabled ?? true,
    meta: {
      warn: tunable && opts.warn !== undefined ? { default: opts.warn, unit: opts.unit ?? "", direction } : undefined,
      crit: tunable && opts.crit !== undefined ? { default: opts.crit, unit: opts.unit ?? "", direction } : undefined,
      defaultForTicks: opts.forTicks,
      defaultEnvs: opts.envs,
      defaultEnabled: opts.enabled ?? true,
    },
    async evaluate(ctx) {
      const breaches: Breach[] = [];
      for (const { entityId, value } of await fetch(ctx)) {
        if (!hasNumber(value)) continue;
        const breachesCrit = crit !== undefined && (direction === "above" ? value > crit : value < crit);
        const breachesWarn = warn !== undefined && (direction === "above" ? value > warn : value < warn);
        if (!breachesCrit && !breachesWarn) continue;
        breaches.push({
          entityId,
          severity: breachesCrit ? "crit" : "warn",
          value,
          message: opts.format(entityId, value, t),
        });
      }
      return breaches;
    },
    async withoutData(ctx, openEntityIds) {
      const samples = await fetch(ctx);
      const judged = new Set(samples.filter((s) => s.value === null || hasNumber(s.value)).map((s) => s.entityId));
      return openEntityIds.filter((id) => !judged.has(id) && (opts.watched?.(ctx, id) ?? true));
    },
  };
}

export function absenceRule(
  opts: {
    id: string;
    title: string;
    measurement: Measurement;
    tag: string;
    /** Registry entities expected to be writing. entityId is the stable
     * state key (node uuid); label is what humans see in alert messages. */
    expected: (ctx: EnvContext) => { entityId: string; label?: string }[];
    silentAfterMs: number;
  },
  overrides: RuleOverrides,
): AlertRule {
  const o = overrides[opts.id] ?? {};
  const defaultEnvs: Env[] = ["prod", "staging"]; // absence detection is disabled for dev
  // The tunable knob is exposed in minutes (crit column), stored default is ms.
  const silentAfterMs = o.crit != null ? o.crit * 60_000 : opts.silentAfterMs;
  const lastSeenByEntity = perTick(async () => {
    const lastWrites = await queryLastWriteByTag(opts.measurement, opts.tag, "24h");
    return new Map(lastWrites.map((w) => [w.tagValue, new Date(w.lastSeen).getTime()]));
  });
  return {
    id: opts.id,
    title: opts.title,
    envs: o.envs ?? defaultEnvs,
    forTicks: o.forTicks ?? 2,
    enabled: o.enabled ?? true,
    meta: {
      crit: { default: opts.silentAfterMs / 60_000, unit: "min", direction: "above" },
      defaultForTicks: 2,
      defaultEnvs,
    },
    async evaluate(ctx) {
      const lastSeenBy = await lastSeenByEntity(ctx);
      const breaches: Breach[] = [];
      for (const entity of opts.expected(ctx)) {
        const lastSeen = lastSeenBy.get(entity.entityId);
        // 24h prior-report requirement: an entity that never wrote in the
        // last day is a provisioning problem, not a fresh outage. This also
        // keeps freshly registered nodes quiet until their first report. An
        // alert that is already open stays open (withoutData).
        if (lastSeen === undefined) continue;
        const silentForMs = ctx.now.getTime() - lastSeen;
        if (silentForMs < silentAfterMs) continue;
        breaches.push({
          entityId: entity.entityId,
          severity: "crit",
          value: Math.round(silentForMs / 1000),
          message: `${opts.title}: ${entity.label ?? entity.entityId} last reported ${Math.round(silentForMs / 60000)}m ago`,
        });
      }
      return breaches;
    },
    async withoutData(ctx, openEntityIds) {
      const lastSeenBy = await lastSeenByEntity(ctx);
      const expected = new Set(opts.expected(ctx).map((e) => e.entityId));
      return openEntityIds.filter((id) => expected.has(id) && !lastSeenBy.has(id));
    },
  };
}

export function probeRule(
  opts: {
    id: string;
    title: string;
    forTicks: number;
    envs?: Env[];
    /** Which probe results this rule owns. */
    match: (probeId: string) => boolean;
    severity: (probeId: string, env: Env) => Severity;
  },
  overrides: RuleOverrides,
): AlertRule {
  const o = overrides[opts.id] ?? {};
  return {
    id: opts.id,
    title: opts.title,
    envs: o.envs ?? opts.envs,
    forTicks: o.forTicks ?? opts.forTicks,
    enabled: o.enabled ?? true,
    meta: { defaultForTicks: opts.forTicks, defaultEnvs: opts.envs },
    async evaluate(ctx) {
      const breaches: Breach[] = [];
      for (const probe of ctx.probeResults.values()) {
        if (!opts.match(probe.id) || probe.ok) continue;
        breaches.push({
          entityId: probe.id,
          severity: opts.severity(probe.id, ctx.env),
          value: probe.statusCode,
          message: `Probe ${probe.id} failed: ${probe.statusCode ?? probe.error ?? "unknown error"}`,
        });
      }
      return breaches;
    },
  };
}

/** Rules with bespoke evaluate logic still get override resolution and knob
 * metadata; evaluate receives the effective thresholds as `t`. */
export function customRule(
  opts: {
    id: string;
    title: string;
    forTicks: number;
    envs?: Env[];
    warn?: RuleKnob;
    crit?: RuleKnob;
    /** Code default for enabled; an alert_rule_config row still wins. */
    enabled?: boolean;
    needsFreshSnapshot?: boolean;
    evaluate: (ctx: EnvContext, t: { warn: number; crit: number }) => Promise<Breach[]>;
    withoutData?: AlertRule["withoutData"];
  },
  overrides: RuleOverrides,
): AlertRule {
  const o = overrides[opts.id] ?? {};
  const t = {
    warn: o.warn ?? opts.warn?.default ?? NaN,
    crit: o.crit ?? opts.crit?.default ?? NaN,
  };
  return {
    id: opts.id,
    title: opts.title,
    envs: o.envs ?? opts.envs,
    forTicks: o.forTicks ?? opts.forTicks,
    enabled: o.enabled ?? opts.enabled ?? true,
    needsFreshSnapshot: opts.needsFreshSnapshot,
    meta: { warn: opts.warn, crit: opts.crit, defaultForTicks: opts.forTicks, defaultEnvs: opts.envs, defaultEnabled: opts.enabled ?? true },
    evaluate: (ctx) => opts.evaluate(ctx, t),
    withoutData: opts.withoutData,
  };
}

// --- Fetch helpers shared by threshold rules ---

/** One read per tick, however many rules ask: the engine hands every rule of
 * a tick the same ctx. */
export function perTick<T>(read: (ctx: EnvContext) => Promise<T>): (ctx: EnvContext) => Promise<T> {
  const byTick = new WeakMap<EnvContext, Promise<T>>();
  return (ctx) => {
    let pending = byTick.get(ctx);
    if (!pending) {
      pending = read(ctx);
      byTick.set(ctx, pending);
    }
    return pending;
  };
}

/** Latest value of a Supabase platform series as a single "supabase" entity. */
export async function supabaseLatest(
  query: (fluxRange: string, window: string) => Promise<PlatformPoint[]>,
  ctx: EnvContext,
): Promise<ThresholdSample[]> {
  const series = await query("15m", "5m");
  const latest = series.at(-1);
  if (latest === undefined) throw new NoDataError("Supabase platform metrics");
  return [{ entityId: "supabase", value: latest.value }];
}

const obsNodes = perTick(() => queryLatestObsNodeFields("10m"));
const ingestHosts = perTick(() => queryLatestHostSystemFields("10m"));
const INGEST_COUNT_FIELDS = ["ingest_sessions_refused_full", "ingest_lookup_failures"] as const;
const ingestCounts = perTick(() => queryHostSystemFieldSums(INGEST_COUNT_FIELDS, INGEST_COUNTER_WINDOW));

/** Is this node expected to report? Not when it is off on purpose. */
export const isExpectedNode = (node: RegistryNode) => node.status === "linked" && !node.maintenance;

type NodeSamples = Pick<Parameters<typeof thresholdRule>[0], "fetch" | "watched">;

/** One number per OBS node, for a threshold rule. */
export function obsNodeNumber(pick: (fields: Record<string, number>) => number | null | undefined): NodeSamples {
  return {
    fetch: async (ctx) => (await obsNodes(ctx)).map((node) => ({ entityId: node.nodeId, value: pick(node.fields) })),
    watched: (ctx, id) => ctx.registry.obsNodes.some((n) => n.id === id && isExpectedNode(n)),
  };
}

const isWatchedIngestNode = (ctx: EnvContext, id: string) => ctx.registry.ingestNodes.some((n) => n.id === id && isExpectedNode(n));

/** One number per ingest host, for a threshold rule. `pick` also gets the node's own row, when it has one. */
export function ingestHostNumber(pick: (fields: Record<string, number>, node?: RegistryNode) => number | null | undefined): NodeSamples {
  return {
    fetch: async (ctx) => {
      const nodes = new Map(ctx.registry.ingestNodes.map((node) => [node.id, node]));
      return (await ingestHosts(ctx)).map((host) => ({ entityId: host.nodeId, value: pick(host.fields, nodes.get(host.nodeId)) }));
    },
    watched: isWatchedIngestNode,
  };
}

/** Samples that come from the health frames of the ingest nodes. A node that is
 * off on purpose has none. A silent one has no number, whatever its last frames
 * said: its open alert stays open and no new one starts. */
function fromHealthFrames({ fetch, watched }: NodeSamples): NodeSamples {
  return {
    fetch: async (ctx) => {
      const lastReport = new Map((await ingestHosts(ctx)).map((host) => [host.nodeId, new Date(host.time).getTime()]));
      const isSilent = (id: string) => ctx.now.getTime() - (lastReport.get(id) ?? 0) >= NODE_SILENT_AFTER_MS;
      return (await fetch(ctx))
        .filter(({ entityId }) => isWatchedIngestNode(ctx, entityId))
        .map((sample) => (isSilent(sample.entityId) ? { ...sample, value: undefined } : sample));
    },
    watched,
  };
}

/** A number of each ingest node's last health frame, for a threshold rule. */
export function ingestHealthNumber(pick: Parameters<typeof ingestHostNumber>[0]): NodeSamples {
  return fromHealthFrames(ingestHostNumber(pick));
}

/** What each ingest node counted in INGEST_COUNTER_WINDOW, for a threshold rule.
 * Every health frame has both counts, also when they are 0. */
export function ingestHealthCount(field: (typeof INGEST_COUNT_FIELDS)[number]): NodeSamples {
  return fromHealthFrames({
    fetch: async (ctx) => (await ingestCounts(ctx)).map((node) => ({ entityId: node.nodeId, value: node.sums[field] })),
    watched: isWatchedIngestNode,
  });
}

export const pct = (used?: number, total?: number): number | undefined =>
  used !== undefined && total !== undefined && total > 0 ? (used / total) * 100 : undefined;

// --- The catalog ---
