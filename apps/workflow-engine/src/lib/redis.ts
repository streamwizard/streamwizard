import { RedisClient } from "bun";
import type { ConnectionOptions } from "bullmq";

/**
 * BullMQ opens its own connections (one per queue and worker, plus a blocking
 * one per worker) from these options. maxRetriesPerRequest must be null for
 * workers, so a Redis restart pauses them instead of failing jobs.
 */
export function bullConnection(url: string): ConnectionOptions {
  return { url, maxRetriesPerRequest: null };
}

const RECONNECT_MS = 1000;

type Connection = Pick<RedisClient, "connect" | "close" | "onclose">;

/**
 * Bun's client tries again by itself for about half a minute and then gives up
 * for good, or at once when a connection attempt times out. This starts it
 * again each time it gives up, until `close()`.
 */
export function keepConnected<T extends Connection>(client: T, waitMs = RECONNECT_MS): T {
  let closing = false;
  const close = client.close.bind(client);
  client.close = () => {
    closing = true;
    close();
  };
  client.onclose = () => {
    if (closing) return;
    // A failed try ends in onclose again, which plans the next one.
    setTimeout(() => {
      if (!closing) client.connect().catch(() => undefined);
    }, waitMs);
  };
  return client;
}

/** Plain commands for our own counters and markers (rate limits, sent message ids). */
export function createCommandClient(url: string): RedisClient {
  return keepConnected(new RedisClient(url, { autoReconnect: true, enableOfflineQueue: false }));
}
