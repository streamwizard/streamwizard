import { reportError } from "@repo/sentry";
import type { ServiceName } from "@repo/service-token";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

// Trusted server-side consumers (obs-auto-switcher) that receive every
// bot-routed message across ALL user rooms, unmasked — unlike monitors
// (sanitized/masked observability) and subscribers (own room only). The
// role is gated on a service token (scope consumer), never a user token.
export const consumers = new Set<ServerWebSocket<ConnectionData>>();

export function addConsumer(ws: ServerWebSocket<ConnectionData>): void {
  consumers.add(ws);
}

export function removeConsumer(ws: ServerWebSocket<ConnectionData>): void {
  consumers.delete(ws);
}

export function broadcastToConsumers(userId: string, type: string, payload: unknown): void {
  if (consumers.size === 0) return;

  const msg = JSON.stringify({ userId, type, payload, ts: Date.now() });
  for (const ws of consumers) {
    const filter = ws.data.consumerTypes;
    if (filter && filter.size > 0 && !filter.has(type)) continue;
    ws.send(msg);
  }
}

/** A deploy or a lost connection leaves the old socket open this long at most. */
const OVERLAP_MS = 3 * 60_000;
const reportedServices = new Set<string>();
/** Services that can run in several copies (see docs/dokploy-deploy.md): the Twitch bot by shard, the workflow engine because one copy claims each job. */
const MAY_RUN_TWICE = new Set<string>(["streamwizard-bot", "workflow-engine"] satisfies ServiceName[]);

/**
 * Reports a service that is connected twice: two auto switchers would both
 * switch the same scenes. One in test mode doesn't count. Each case is
 * reported once, until only one is left.
 */
export function reportDoubleConsumers(now = Date.now()): void {
  const counts = new Map<string, number>();
  for (const { data } of consumers) {
    if (data.dryRun || now - data.connectedAt < OVERLAP_MS) continue;
    const source = data.source ?? "unknown";
    if (MAY_RUN_TWICE.has(source)) continue;
    counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  for (const source of reportedServices) {
    if ((counts.get(source) ?? 0) < 2) reportedServices.delete(source);
  }
  for (const [source, count] of counts) {
    if (count < 2 || reportedServices.has(source)) continue;
    reportedServices.add(source);
    reportError(new Error("A service that may run only once is connected more than once"), "consumers.double", { source, count });
  }
}
