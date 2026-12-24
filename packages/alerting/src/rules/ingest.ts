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
  INGEST_NIC_CAPACITY_MBPS,
  INGEST_STALL_MIN_SESSION_AGE_MS,
  NODE_CPU_WARN_PCT,
  NODE_RAM_WARN_PCT,
  NODE_SILENT_AFTER_MS,
} from "./thresholds";
import {
  absenceRule,
  customRule,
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
        ...ingestHostNumber((f) => {
          if (f.rx_bytes_per_sec === undefined && f.tx_bytes_per_sec === undefined) return undefined;
          const totalBytesPerSec = (f.rx_bytes_per_sec ?? 0) + (f.tx_bytes_per_sec ?? 0);
          const mbps = (totalBytesPerSec * 8) / 1_000_000;
          return (mbps / INGEST_NIC_CAPACITY_MBPS) * 100;
        }),
        format: (node, v, t) =>
          `Bandwidth on ${node} at ${v.toFixed(1)}% of ${INGEST_NIC_CAPACITY_MBPS} Mbps (warn > ${t.warn}%)`,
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
