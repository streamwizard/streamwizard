import { RedisClient } from "bun";
import { reportError } from "@repo/sentry";
import type { Bus } from "./relay";

const CHANNEL = "ws-server:cluster";
const RETRY_MS = 2_000;

/**
 * Keeps one Redis connection up: connect, run `ready` (e.g. SUBSCRIBE), and on
 * any close or failure start over with a fresh client after RETRY_MS. Reports
 * once per outage. No offline queue: a command during an outage fails at once
 * instead of piling up and landing late.
 */
function keepConnected(
  url: string,
  role: string,
  ready: (c: RedisClient) => Promise<unknown>,
  onBack?: () => void,
): () => RedisClient | null {
  let current: RedisClient | null = null;
  let healthy = true;
  let everReady = false;
  /** A ready connection was lost since the last one (the first connect is not a reconnect). */
  let lost = false;

  const connect = () => {
    const client = new RedisClient(url, { autoReconnect: false, enableOfflineQueue: false });
    let failed = false;
    const retry = (error: unknown) => {
      if (failed) return;
      failed = true;
      if (current === client) current = null;
      if (everReady) lost = true;
      if (healthy) reportError(error, `ws-server.cluster-${role}`);
      healthy = false;
      try {
        client.close();
      } catch {}
      setTimeout(connect, RETRY_MS);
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
        everReady = true;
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
