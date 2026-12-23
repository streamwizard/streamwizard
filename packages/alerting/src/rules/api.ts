import type { AlertRule, RuleOverrides } from "../types";
import {
  queryEventsubConnectionLatest,
  queryEventsubLastEvent,
  queryEventsubShardLatest,
  queryHttpErrorRateByService,
  queryHttpP95ByService,
  queryLastWriteByTag,
} from "@repo/metrics";
import type { Breach } from "../types";
import {
  API_5XX_MIN_REQUESTS,
  API_5XX_RATE_PCT,
  API_P95_WARN_MS,
  EVENTSUB_DISCONNECTED_COLLAPSE_SHARDS,
  EVENTSUB_DISCONNECTED_MIN,
  EVENTSUB_HEARTBEAT_STALE_MIN,
  EVENTSUB_SHARDS_DEGRADED_MIN_SHARDS,
  EVENTSUB_SHARDS_DEGRADED_PCT,
  EVENTSUB_SILENCE_MIN,
  SERVICE_SILENT_AFTER_MIN,
} from "./thresholds";
import {
  disconnectedBreaches,
  freshHeartbeats,
  heartbeatStaleBreaches,
  shardsDegradedBreaches,
  shardsWithoutRows,
} from "./eventsub-shards";
import {
  customRule,
  perTick,
} from "./builders";

// A day back, so a service or shard that went quiet is still found.
const lastRequests = perTick(async () => {
  const lastWrites = await queryLastWriteByTag("http_request", "service", "24h");
  return new Map(lastWrites.map((w) => [w.tagValue, new Date(w.lastSeen).getTime()]));
});
const heartbeats = perTick(() => queryEventsubShardLatest("24h"));

/** HTTP / API and EventSub rules. */
export function apiRules(overrides: RuleOverrides): AlertRule[] {
  // The window is wide so a long outage keeps its start.
  const disconnectedMin = overrides["eventsub.disconnected"]?.crit ?? EVENTSUB_DISCONNECTED_MIN;
  const connectionRangeMin = Math.max(24 * 60, Math.ceil(disconnectedMin) * 2);
  const connections = perTick(() => queryEventsubConnectionLatest(`${connectionRangeMin}m`));

  return [
    // Application plane
    customRule(
      {
        id: "api.5xx_rate",
        title: "HTTP 5xx error rate high",
        forTicks: 1,
        crit: { default: API_5XX_RATE_PCT, unit: "%", direction: "above" },
        async evaluate(ctx, t) {
          const services = await queryHttpErrorRateByService("5m");
          const breaches: Breach[] = [];
          for (const svc of services) {
            if (svc.total < API_5XX_MIN_REQUESTS) continue;
            const rate = (svc.errors5xx / svc.total) * 100;
            if (rate <= t.crit) continue;
            breaches.push({
              entityId: svc.service,
              severity: "crit",
              value: rate,
              message: `${svc.service} returning ${rate.toFixed(1)}% 5xx (${svc.errors5xx}/${svc.total} in 5m)`,
            });
          }
          return breaches;
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "api.p95_latency",
        title: "HTTP p95 latency high",
        forTicks: 2,
        warn: { default: API_P95_WARN_MS, unit: "ms", direction: "above" },
        async evaluate(ctx, t) {
          const services = await queryHttpP95ByService("10m");
          return services
            .filter((svc) => svc.p95Ms > t.warn)
            .map((svc) => ({
              entityId: svc.service,
              severity: "warn" as const,
              value: svc.p95Ms,
              message: `${svc.service} p95 latency ${svc.p95Ms.toFixed(0)}ms over 10m (warn > ${t.warn}ms)`,
            }));
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "api.service_silent",
        title: "Service stopped reporting requests",
        forTicks: 2,
        envs: ["prod", "staging"],
        warn: { default: SERVICE_SILENT_AFTER_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          const lastSeenByService = await lastRequests(ctx);
          const breaches: Breach[] = [];
          for (const service of ctx.registry.services) {
            const lastSeen = lastSeenByService.get(service);
            if (lastSeen === undefined) continue; // never wrote in 24h — provisioning, not an outage
            const silentForMs = ctx.now.getTime() - lastSeen;
            if (silentForMs < t.warn * 60_000) continue;
            // http_request only moves with real traffic (/health is excluded),
            // so on a quiet service silence alone can't tell idle from broken —
            // it flapped for hours on prod. Only fire when the black-box probe
            // agrees the service is down.
            if (ctx.probeResults.get(service)?.ok !== false) continue;
            breaches.push({
              entityId: service,
              severity: "crit",
              value: Math.round(silentForMs / 1000),
              message: `${service} hasn't written http_request for ${Math.round(silentForMs / 60000)}m and its health probe is failing`,
            });
          }
          return breaches;
        },
        // The probe says when a service without traffic is up again.
        async withoutData(ctx, openEntityIds) {
          const lastSeenByService = await lastRequests(ctx);
          return openEntityIds.filter((id) => !lastSeenByService.has(id) && ctx.probeResults.get(id)?.ok === false);
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "eventsub.disconnected",
        title: "EventSub connection down",
        forTicks: 1,
        envs: ["prod", "staging"],
        crit: { default: EVENTSUB_DISCONNECTED_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          // Per shard (entity service#shard).
          return disconnectedBreaches(
            await connections(ctx),
            ctx.now.getTime(),
            t.crit,
            connectionRangeMin,
            EVENTSUB_DISCONNECTED_COLLAPSE_SHARDS,
          );
        },
        // A shard only writes when its connection changes, so its heartbeat
        // also says that it is back.
        async withoutData(ctx, openEntityIds) {
          const [changes, latest] = await Promise.all([connections(ctx), heartbeats(ctx)]);
          const connected = freshHeartbeats(latest, ctx.now.getTime(), EVENTSUB_HEARTBEAT_STALE_MIN).filter((row) => row.connected);
          return shardsWithoutRows(openEntityIds, [...changes, ...connected]);
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "eventsub.heartbeat_stale",
        title: "EventSub shard stopped sending heartbeats",
        forTicks: 1,
        envs: ["prod", "staging"],
        crit: { default: EVENTSUB_HEARTBEAT_STALE_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          return heartbeatStaleBreaches(await heartbeats(ctx), ctx.now.getTime(), t.crit);
        },
        // Nothing here knows how many shards there should be, so the alert of
        // a shard retired on purpose is closed by hand.
        withoutData: async (ctx, openEntityIds) => shardsWithoutRows(openEntityIds, await heartbeats(ctx)),
      },
      overrides,
    ),
    customRule(
      {
        id: "eventsub.shards_degraded",
        title: "Many EventSub shards down",
        forTicks: 2,
        envs: ["prod", "staging"],
        warn: { default: EVENTSUB_SHARDS_DEGRADED_PCT, unit: "%", direction: "above" },
        async evaluate(ctx, t) {
          return shardsDegradedBreaches(
            await heartbeats(ctx),
            ctx.now.getTime(),
            t.warn,
            EVENTSUB_HEARTBEAT_STALE_MIN,
            EVENTSUB_SHARDS_DEGRADED_MIN_SHARDS,
          );
        },
        async withoutData(ctx, openEntityIds) {
          const fresh = freshHeartbeats(await heartbeats(ctx), ctx.now.getTime(), EVENTSUB_HEARTBEAT_STALE_MIN);
          return openEntityIds.filter((id) => !fresh.some((row) => row.service === id));
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "eventsub.silence",
        title: "EventSub pipeline silent while channels are live",
        forTicks: 1,
        envs: ["prod", "staging"],
        needsFreshSnapshot: true,
        warn: { default: EVENTSUB_SILENCE_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          if (!ctx.registry.anyChannelLive) return [];
          // Query range tracks the threshold so a raised limit still finds the last event.
          const rangeMin = Math.max(30, Math.ceil(t.warn));
          const lastEvent = await queryEventsubLastEvent(`${rangeMin}m`);
          if (lastEvent && ctx.now.getTime() - new Date(lastEvent).getTime() < t.warn * 60_000) return [];
          return [
            {
              entityId: "",
              severity: "warn",
              message: `No EventSub events received in ${Math.round(t.warn)}m while at least one tracked channel is live`,
            },
          ];
        },
      },
      overrides,
    ),
  ];
}
