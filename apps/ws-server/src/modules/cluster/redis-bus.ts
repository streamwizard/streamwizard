import { RedisClient } from "bun";
import { reportError } from "@repo/sentry";
import type { Bus } from "./relay";

const CHANNEL = "ws-server:cluster";
const RETRY_MS = 2_000;

type Client = Pick<RedisClient, "connect" | "close" | "onclose">;

/**
 * Keeps one Redis connection up: connect, run `ready` (e.g. SUBSCRIBE), and on
 * any close or failure start over with a fresh client after `retryMs`. Reports
 * once per outage. No offline queue: a command during an outage fails at once
 * instead of piling up and landing late. `onBack` runs when `ready` succeeds
 * after any failure (also a failed first connect at boot); a clean first
 * connect doesn't run it. Exported with `create` and `retryMs` for tests.
 */
export function keepConnected<C extends Client = RedisClient>(
  url: string,
  role: string,
  ready: (c: C) => Promise<unknown>,
  onBack?: () => void,
  create: (url: string) => C = (u) => new RedisClient(u, { autoReconnect: false, enableOfflineQueue: false }) as unknown as C,
  retryMs = RETRY_MS,
): () => C | null {
  let current: C | null = null;
  let healthy = true;
  /** Something failed since the last ready connection: messages may have been missed. */
  let lost = false;

  const connect = () => {
    const client = create(url);
    let failed = false;
    const retry = (error: unknown) => {
      if (failed) return;
      failed = true;
      if (current === client) current = null;
      lost = true;
      if (healthy) reportError(error, `ws-server.cluster-${role}`);
      healthy = false;
      try {
        client.close();
      } catch {}
      setTimeout(connect, retryMs);
    };
    client.onclose = (error) => retry(error ?? new Error(`redis ${role} closed`));
    client
      .connect()
      .then(() => ready(client))
      .then(() => {
        if (failed) return;
        current = client;
        if (!healthy) console.log(`[cluster] redis ${role} back`);
        healthy = true;
        if (lost) {
          lost = false;
          onBack?.();
        }
      }, retry);
  };
  connect();
  return () => current;
}

/**
 * Bus over Redis (Valkey) pub/sub. The subscriber needs its own connection
 * (subscribe mode blocks other commands); it subscribes again after every
 * reconnect. A message published during an outage is dropped.
 */
export function redisBus(url: string): Bus {
  const pub = keepConnected(url, "publish", async () => {});

  return {
    publish(data) {
      const client = pub();
      return client ? client.publish(CHANNEL, data) : Promise.reject(new Error("redis publisher not connected"));
    },
    subscribe(onMessage, onResubscribed) {
      keepConnected(url, "subscribe", (c) => c.subscribe(CHANNEL, (message) => onMessage(message)), onResubscribed);
    },
  };
}
