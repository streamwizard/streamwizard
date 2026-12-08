import { reportError } from "@repo/sentry";
import type { BotBroadcast } from "@repo/schemas/ws-server";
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
  subscribe(onMessage: (data: string) => void): void;
}

export type ClusterEvent =
  | { kind: "broadcast"; msg: BotBroadcast; source?: string }
  | { kind: "revoke"; userId: string; scope: RevokeScope }
  | { kind: "revoke-node"; nodeId: string };

export interface ClusterHandlers {
  broadcast(msg: BotBroadcast, source?: string): void;
  revoke(userId: string, scope: RevokeScope): Promise<unknown>;
  revokeNode(nodeId: string): void;
}

export interface Relay {
  publish(event: ClusterEvent): void;
}

export function createRelay(bus: Bus, handlers: ClusterHandlers, origin: string = crypto.randomUUID()): Relay {
  let publishFailing = false;

  bus.subscribe((data) => {
    let event: ClusterEvent & { origin?: string };
    try {
      event = JSON.parse(data);
    } catch (error) {
      reportError(error, "ws-server.cluster-parse");
      return;
    }
    if (event.origin === origin) return;
    try {
      if (event.kind === "broadcast") handlers.broadcast(event.msg, event.source);
      else if (event.kind === "revoke") {
        handlers.revoke(event.userId, event.scope).catch((error) => reportError(error, "ws-server.cluster-revoke"));
      } else if (event.kind === "revoke-node") handlers.revokeNode(event.nodeId);
    } catch (error) {
      reportError(error, "ws-server.cluster-deliver");
    }
  });

  return {
    publish(event) {
      bus.publish(JSON.stringify({ ...event, origin })).then(
        () => {
          publishFailing = false;
        },
        (error) => {
          // Once per outage, not once per message.
          if (!publishFailing) reportError(error, "ws-server.cluster-publish");
          publishFailing = true;
        },
      );
    },
  };
}

let relay: Relay | null = null;

export function startCluster(bus: Bus, handlers: ClusterHandlers): void {
  relay = createRelay(bus, handlers);
}

/** Tell the other replicas. A no-op without REDIS_URL. */
export function publishToCluster(event: ClusterEvent): void {
  relay?.publish(event);
}
