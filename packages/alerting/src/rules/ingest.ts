import type { AlertRule, RuleOverrides } from "../types";
import {
  queryHostSystemFieldSums,
  queryIngestStreamActivity,
} from "@repo/metrics";
import type { Breach } from "../types";
import {
  DISK_CRIT_PCT,
  DISK_WARN_PCT,
  INGEST_BANDWIDTH_WARN_PCT,
  INGEST_CLOCK_DRIFT_CRIT_PPM,
  INGEST_CLOCK_DRIFT_WARN_PPM,
  INGEST_CLOCK_ERROR_CRIT_MS,
  INGEST_CLOCK_ERROR_WARN_MS,
  INGEST_COUNTER_WINDOW,
  INGEST_LOOKUP_FAILURES_CRIT,
  INGEST_LOOKUP_FAILURES_WARN,
  INGEST_REFUSED_FULL_WARN,
  INGEST_NIC_CAPACITY_MBPS,
  INGEST_STALL_MIN_SESSION_AGE_MS,
  NODE_CPU_WARN_PCT,
  NODE_RAM_WARN_PCT,
  NODE_SILENT_AFTER_MS,
} from "./thresholds";
import {
  absenceRule,
  customRule,
  hostSystemField,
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
        fetch: (ctx) => hostSystemField(ctx, (f) => f.cpu_pct),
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
        fetch: (ctx) => hostSystemField(ctx, (f) => pct(f.mem_used_mb, f.mem_total_mb)),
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
        fetch: (ctx) =>
          hostSystemField(ctx, (f) => {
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
        fetch: (ctx) => hostSystemField(ctx, (f) => f.disk_used_pct),
        format: (node, v, t) => `Disk on ${node} at ${v.toFixed(1)}% (warn > ${t.warn}%, crit > ${t.crit}%)`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.ws_broadcast_down",
        title: "Ingest node WS broadcast link down",
        // ~45s sustained at the 15s tick — rides out the client's normal
        // reconnect backoff (caps at 30s) without flapping.
        forTicks: 3,
        warn: 1,
        direction: "below",
        // The field is 0/1 and only written by nodes that have WS broadcast
        // configured, so absence (old node version / WS disabled) stays quiet.
        tunable: false,
        fetch: (ctx) => hostSystemField(ctx, (f) => f.ws_broadcast_connected),
        format: (node) => `WS broadcast link from ${node} to ws-server is down`,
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
        // Dev too: the local full stack's ws-server writes host_system (SWIRL-424).
        envs: ["prod", "staging", "dev"],
        expected: (ctx) =>
          ctx.registry.ingestNodes
            .filter((n) => n.status === "linked" && !n.maintenance)
            .map((n) => ({ entityId: n.id, label: n.tailscaleIp ? `${n.name} (${n.tailscaleIp})` : n.name })),
      },
      overrides,
    ),
    // The Rust ingest (SWIRL-151): fields from its node_health frame, written
    // into host_system by ws-server (SWIRL-424). A node without them has none,
    // so these stay quiet there. A stopped or hung Rust ingest stops the
    // host_system writes altogether: ingest.node_silent above.
    thresholdRule(
      {
        id: "ingest.clock_drift",
        title: "Ingest clock drift high",
        forTicks: 2,
        warn: INGEST_CLOCK_DRIFT_WARN_PPM,
        crit: INGEST_CLOCK_DRIFT_CRIT_PPM,
        unit: "ppm",
        fetch: (ctx) => hostSystemField(ctx, (f) => f.ingest_clock_drift_ppm_max),
        format: (node, v, t) =>
          `Clock drift between phones and the ingest on ${node} up to ${v.toFixed(0)} ppm (warn > ${t.warn}, crit > ${t.crit}); on every session: the node's clock (chrony, clocksource), on one: that phone`,
      },
      overrides,
    ),
    thresholdRule(
      {
        id: "ingest.clock_error",
        title: "Ingest playout clock behind",
        forTicks: 2,
        warn: INGEST_CLOCK_ERROR_WARN_MS,
        crit: INGEST_CLOCK_ERROR_CRIT_MS,
        unit: "ms",
        fetch: (ctx) => hostSystemField(ctx, (f) => f.ingest_clock_error_ms_max),
        format: (node, v, t) =>
          `Playout clock on ${node} up to ${v.toFixed(0)} ms off its target (warn > ${t.warn} ms, crit > ${t.crit} ms): a clock drifts faster than the 500 ppm slew limit`,
      },
      overrides,
    ),
    customRule(
      {
        id: "ingest.sessions_refused_full",
        title: "Ingest refusing sessions: full",
        forTicks: 1,
        warn: { default: INGEST_REFUSED_FULL_WARN, unit: `per ${INGEST_COUNTER_WINDOW}`, direction: "above" },
        async evaluate(_ctx, t) {
          const nodes = await queryHostSystemFieldSums(["ingest_sessions_refused_full"], INGEST_COUNTER_WINDOW);
          return nodes.flatMap(({ nodeId, sums }) => {
            const n = sums.ingest_sessions_refused_full ?? 0;
            return n > t.warn
              ? [{
                  entityId: nodeId,
                  severity: "warn" as const,
                  value: n,
                  message: `${n} sessions refused on ${nodeId} in ${INGEST_COUNTER_WINDOW} (warn > ${t.warn}): session table or key ring full`,
                }]
              : [];
          });
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "ingest.lookup_failures",
        title: "Ingest session lookups failing",
        forTicks: 1,
        warn: { default: INGEST_LOOKUP_FAILURES_WARN, unit: `per ${INGEST_COUNTER_WINDOW}`, direction: "above" },
        crit: { default: INGEST_LOOKUP_FAILURES_CRIT, unit: `per ${INGEST_COUNTER_WINDOW}`, direction: "above" },
        async evaluate(_ctx, t) {
          const nodes = await queryHostSystemFieldSums(["ingest_lookup_failures"], INGEST_COUNTER_WINDOW);
          return nodes.flatMap(({ nodeId, sums }) => {
            const n = sums.ingest_lookup_failures ?? 0;
            if (n <= t.warn) return [];
            return [{
              entityId: nodeId,
              severity: n > t.crit ? ("crit" as const) : ("warn" as const),
              value: n,
              message: `${n} rest-api session lookups or re-checks from ${nodeId} got no usable answer in ${INGEST_COUNTER_WINDOW} (unreachable, timeout, 5xx, rejected node key)`,
            }];
          });
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "ingest.stream_stall",
        title: "Ingest stream stalled",
        forTicks: 2,
        envs: ["prod", "staging", "dev"],
        async evaluate(ctx) {
          if (ctx.registry.liveIngestSessions.length === 0) return [];
          const activity = await queryIngestStreamActivity("2m");
          const activeSessionIds = new Set(activity.filter((a) => a.kbps > 0).map((a) => a.sessionId));
          const breaches: Breach[] = [];
          for (const session of ctx.registry.liveIngestSessions) {
            // Skip sessions that just started — first samples may still be in flight.
            if (ctx.now.getTime() - new Date(session.startedAt).getTime() < INGEST_STALL_MIN_SESSION_AGE_MS)
              continue;
            if (activeSessionIds.has(session.sessionId)) continue;
            breaches.push({
              entityId: session.sessionId,
              severity: "crit",
              message: `Session ${session.sessionId} is live in the DB but no bytes are flowing`,
            });
          }
          return breaches;
        },
      },
      overrides,
    ),
  ];
}
