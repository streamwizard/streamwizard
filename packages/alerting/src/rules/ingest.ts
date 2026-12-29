import type { AlertRule, RuleOverrides } from "../types";
import {
  queryIngestStreamActivity,
} from "@repo/metrics";
import { getNodesOfOpenIngestSessions } from "@repo/supabase/queries/ingest/node-sessions";
import type { Breach } from "../types";
import {
  DISK_CRIT_PCT,
  DISK_WARN_PCT,
  INGEST_BANDWIDTH_WARN_PCT,
  INGEST_CLOCK_DRIFT_CRIT_PPM,
  INGEST_CLOCK_DRIFT_WARN_PPM,
  INGEST_CLOCK_ERROR_CRIT_MS,
  INGEST_CLOCK_ERROR_WARN_MS,
  INGEST_CLOCK_FOR_TICKS,
  INGEST_COUNTER_WINDOW,
  INGEST_LOOKUP_FAILURES_CRIT,
  INGEST_LOOKUP_FAILURES_WARN,
  INGEST_NIC_CAPACITY_MBPS,
  INGEST_REFUSED_FULL_WARN,
  INGEST_STALL_MIN_SESSION_AGE_MS,
  NODE_CPU_WARN_PCT,
  NODE_RAM_WARN_PCT,
  NODE_SILENT_AFTER_MS,
} from "./thresholds";
import {
  absenceRule,
  customRule,
  ingestHealthCount,
  ingestHealthNumber,
  ingestHostNumber,
  isExpectedNode,
  pct,
  thresholdRule,
} from "./builders";

/** Ingest node rules. */
export function ingestRules(overrides: RuleOverrides): AlertRule[] {
  return [
    // Ingest boxes
    thresholdRule(
      {
        id: "ingest.host_cpu",
        title: "Ingest host CPU high",
        forTicks: 2,
        warn: NODE_CPU_WARN_PCT,
        unit: "%",
        ...ingestHostNumber((f) => f.cpu_pct),
        format: (node, v, t) => `CPU on ${node} at ${v.toFixed(1)}% (warn > ${t.warn}%)`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.host_mem",
        title: "Ingest host memory high",
        forTicks: 2,
        warn: NODE_RAM_WARN_PCT,
        unit: "%",
        ...ingestHostNumber((f) => pct(f.mem_used_mb, f.mem_total_mb)),
        format: (node, v, t) => `Memory on ${node} at ${v.toFixed(1)}% (warn > ${t.warn}%)`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.bandwidth",
        title: "Ingest host bandwidth saturating",
        forTicks: 3,
        warn: INGEST_BANDWIDTH_WARN_PCT,
        unit: "%",
        ...ingestHostNumber((f, node) => {
          if (f.rx_bytes_per_sec === undefined && f.tx_bytes_per_sec === undefined) return undefined;
          const totalBytesPerSec = (f.rx_bytes_per_sec ?? 0) + (f.tx_bytes_per_sec ?? 0);
          const mbps = (totalBytesPerSec * 8) / 1_000_000;
          return (mbps / (node?.nicCapacityMbps ?? INGEST_NIC_CAPACITY_MBPS)) * 100;
        }),
        format: (node, v, t) => `Bandwidth on ${node} at ${v.toFixed(1)}% of its network speed (warn > ${t.warn}%)`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.disk_full",
        title: "Ingest host disk filling up",
        forTicks: 2,
        warn: DISK_WARN_PCT,
        crit: DISK_CRIT_PCT,
        unit: "%",
        ...ingestHostNumber((f) => f.disk_used_pct),
        format: (node, v, t) => `Disk on ${node} at ${v.toFixed(1)}% (warn > ${t.warn}%, crit > ${t.crit}%)`,
      },
      overrides,
    ),
    absenceRule(
      {
        id: "ingest.node_silent",
        title: "Ingest node gone silent",
        measurement: "host_system",
        tag: "node_id",
        silentAfterMs: NODE_SILENT_AFTER_MS,
        expected: (ctx) =>
          ctx.registry.ingestNodes
            .filter(isExpectedNode)
            .map((n) => ({ entityId: n.id, label: n.tailscaleIp ? `${n.name} (${n.tailscaleIp})` : n.name })),
      },
      overrides,
    ),
    // From the health frames of an ingest node. Older nodes send none, so these
    // four stay quiet for them. While no phone is connected there is no clock to
    // judge.
    thresholdRule(
      {
        id: "ingest.clock_drift",
        title: "Ingest clock drift high",
        forTicks: INGEST_CLOCK_FOR_TICKS,
        warn: INGEST_CLOCK_DRIFT_WARN_PPM,
        crit: INGEST_CLOCK_DRIFT_CRIT_PPM,
        unit: "ppm",
        ...ingestHealthNumber((f) => f.ingest_clock_drift_ppm_max ?? null),
        format: (node, v, t) =>
          `Clocks of ${node} and a phone drift up to ${v.toFixed(0)} ppm apart (warn > ${t.warn}, crit > ${t.crit}). On every stream it is the node's clock (chrony, clocksource), on one it is that phone's`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.clock_error",
        title: "Ingest playout clock behind",
        forTicks: INGEST_CLOCK_FOR_TICKS,
        warn: INGEST_CLOCK_ERROR_WARN_MS,
        crit: INGEST_CLOCK_ERROR_CRIT_MS,
        unit: "ms",
        // A phone that started on a slow connection is off its target too, for
        // up to half an hour: the playout takes that delay out slowly. Only a
        // clock it can't follow is a fault, and that one shows in the drift.
        ...ingestHealthNumber((f) =>
          (f.ingest_clock_drift_ppm_max ?? 0) > INGEST_CLOCK_DRIFT_CRIT_PPM ? (f.ingest_clock_error_ms_max ?? null) : null,
        ),
        format: (node, v, t) =>
          `Playout clock on ${node} is up to ${v.toFixed(0)} ms off its target (warn > ${t.warn} ms, crit > ${t.crit} ms): a clock drifts faster than the playout can follow`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.sessions_refused_full",
        title: "Ingest refusing sessions: full",
        forTicks: 1,
        warn: INGEST_REFUSED_FULL_WARN,
        unit: `count / ${INGEST_COUNTER_WINDOW}`,
        ...ingestHealthCount("ingest_sessions_refused_full"),
        format: (node, v, t) =>
          `${node} refused ${v} sessions in ${INGEST_COUNTER_WINDOW} (warn > ${t.warn}): its session table or key ring is full`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.lookup_failures",
        title: "Ingest session lookups failing",
        forTicks: 1,
        warn: INGEST_LOOKUP_FAILURES_WARN,
        crit: INGEST_LOOKUP_FAILURES_CRIT,
        unit: `count / ${INGEST_COUNTER_WINDOW}`,
        ...ingestHealthCount("ingest_lookup_failures"),
        format: (node, v, t) =>
          `${v} session checks of ${node} at rest-api got no usable answer in ${INGEST_COUNTER_WINDOW} (warn > ${t.warn}, crit > ${t.crit}): unreachable, too slow, an error or a rejected node key`,
      },
      overrides,
    ),
    customRule(
      {
        id: "ingest.stream_stall",
        title: "Ingest stream stalled",
        forTicks: 2,
        envs: ["prod", "staging"],
        needsFreshSnapshot: true,
        async evaluate(ctx) {
          if (ctx.registry.liveIngestSessions.length === 0) return [];
          const activity = await queryIngestStreamActivity("2m");
          const activeSessionIds = new Set(activity.filter((a) => a.kbps > 0).map((a) => a.sessionId));
          const stalled = ctx.registry.liveIngestSessions
            // Skip sessions that just started — first samples may still be in flight.
            .filter((session) => ctx.now.getTime() - new Date(session.startedAt).getTime() >= INGEST_STALL_MIN_SESSION_AGE_MS)
            .map((session) => session.sessionId)
            .filter((sessionId) => !activeSessionIds.has(sessionId));
          if (stalled.length === 0) return [];
          const nodeOf = await getNodesOfOpenIngestSessions(ctx.supabase);
          return stalled.map((sessionId): Breach => ({
            entityId: sessionId,
            severity: "crit",
            message: `Session ${sessionId} is live in the DB but no bytes are flowing`,
            nodeId: nodeOf.get(sessionId),
          }));
        },
      },
      overrides,
    ),
  ];
}
