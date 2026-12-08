import { z } from "zod";
import { reportError } from "@repo/sentry";
import { trackWsMessageDrop } from "@repo/metrics";
import { botBroadcastMessageSchema, revokeRequestSchema, type BotBroadcast } from "@repo/schemas/ws-server";
import { warnOnce } from "@/lib/warn-once";
import type { RevokeScope } from "@/modules/revoke/revoke";

/**
 * Cross-replica fan-out (SWIRL-422). Sockets live in one process, but a bot
 * message, HTTP broadcast or revoke can land on any replica. The replica that
 * receives it delivers to its own sockets first, then publishes on the bus;
 * every other replica delivers to its sockets. A replica skips its own echo
 * (same `origin`), so each socket gets a message exactly once.
 *
 * No bus (REDIS_URL unset) = single replica: publish is a no-op. A bus outage
 * only costs the other replicas' delivery; local delivery never waits on it.
 */

/** One shared channel. Redis pub/sub echoes to the publisher too. */
export interface Bus {
  publish(data: string): Promise<unknown>;
  /** `onResubscribed` runs when the subscription is back after an outage (not on the first connect). */
  subscribe(onMessage: (data: string) => void, onResubscribed?: () => void): void;
}

const eventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("broadcast"), msg: botBroadcastMessageSchema, source: z.string().max(200).optional() }),
  revokeRequestSchema.extend({ kind: z.literal("revoke") }),
  z.object({ kind: z.literal("revoke-node"), nodeId: z.uuid() }),
  z.object({ kind: z.literal("ingest-session-end"), sessionId: z.uuid() }),
]);
const envelopeSchema = z.object({ origin: z.string() });

export type ClusterEvent = z.infer<typeof eventSchema>;

export interface ClusterHandlers {
  broadcast(msg: BotBroadcast, source?: string): void;
  revoke(userId: string, scope: RevokeScope): Promise<unknown>;
  revokeNode(nodeId: string): void;
  endIngestSession(sessionId: string): void;
  /** Revokes published while this replica wasn't subscribed are gone: re-check its credentials. */
  resync(): void;
}

export interface Relay {
  /** Resolves false when the bus refused it (the other replicas didn't get it). */
  publish(event: ClusterEvent): Promise<boolean>;
}

function drop(): void {
  trackWsMessageDrop("bot", "malformed_cluster_event");
  warnOnce("cluster:malformed", "[cluster] dropped a malformed bus message");
}

export function createRelay(bus: Bus, handlers: ClusterHandlers, origin: string = crypto.randomUUID()): Relay {
  let publishFailing = false;

  const onMessage = (data: string) => {
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return drop();
    }
    const from = envelopeSchema.safeParse(raw);
    if (from.success && from.data.origin === origin) return;
    const parsed = eventSchema.safeParse(raw);
    if (!from.success || !parsed.success) return drop();

    const event = parsed.data;
    try {
      if (event.kind === "broadcast") handlers.broadcast(event.msg, event.source);
      else if (event.kind === "revoke") {
        handlers.revoke(event.userId, event.scope).catch((error) => reportError(error, "ws-server.cluster-revoke"));
      } else if (event.kind === "revoke-node") handlers.revokeNode(event.nodeId);
      else handlers.endIngestSession(event.sessionId);
    } catch (error) {
      reportError(error, "ws-server.cluster-deliver");
    }
  };

  bus.subscribe(onMessage, () => {
    try {
      handlers.resync();
    } catch (error) {
      reportError(error, "ws-server.cluster-resync");
    }
  });

  return {
    publish(event) {
      return bus.publish(JSON.stringify({ ...event, origin })).then(
        () => {
          publishFailing = false;
          return true;
        },
        (error) => {
          // Once per outage, not once per message.
          if (!publishFailing) reportError(error, "ws-server.cluster-publish");
          publishFailing = true;
          return false;
        },
      );
    },
  };
}

let relay: Relay | null = null;

export function startCluster(bus: Bus, handlers: ClusterHandlers): void {
  relay = createRelay(bus, handlers);
}

/** Tests only: back to single-process mode. */
export function stopCluster(): void {
  relay = null;
}

/** Tell the other replicas. Resolves true without REDIS_URL (nobody to tell), false when the bus failed. */
export function publishToCluster(event: ClusterEvent): Promise<boolean> {
  return relay ? relay.publish(event) : Promise.resolve(true);
}

/**
 * publishToCluster, retried for a short bus blip: up to `attempts` tries,
 * `delayMs` apart (2.5 s by default). For events that must not be lost (revokes).
 */
export async function publishToClusterWithRetry(event: ClusterEvent, attempts = 5, delayMs = 500): Promise<boolean> {
  for (let i = 1; ; i++) {
    if (await publishToCluster(event)) return true;
    if (i >= attempts) return false;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}
