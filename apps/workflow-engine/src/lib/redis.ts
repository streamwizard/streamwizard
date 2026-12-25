import { RedisClient } from "bun";
import type { ConnectionOptions } from "bullmq";
import type { CounterStore } from "@/modules/limits/rate";

/**
 * BullMQ opens its own connections (one per queue and worker, plus a blocking
 * one per worker) from these options. maxRetriesPerRequest must be null for
 * workers, so a Redis restart pauses them instead of failing jobs.
 */
export function bullConnection(url: string): ConnectionOptions {
  return { url, maxRetriesPerRequest: null };
}

const RECONNECT_MS = 1000;

type CommandClient = CounterStore & { connect(): Promise<unknown>; close(): void };
type Connection = CommandClient & Pick<RedisClient, "onclose">;

function openClient(url: string): RedisClient {
  return new RedisClient(url, { autoReconnect: true, enableOfflineQueue: false });
}

/**
 * Plain commands for our own counters and markers (rate limits, sent message ids).
 *
 * Bun's client tries again by itself for about half a minute and then gives up
 * for good, or at once when a connection attempt times out. Connecting it again
 * looks like it works, but on Bun 1.3 every command still fails. So a client
 * that gave up is replaced by a new one, until `close()`.
 */
export function createCommandClient(url: string, open: (url: string) => Connection = openClient, waitMs = RECONNECT_MS): CommandClient {
  let closing = false;
  let client = start();

  function start(): Connection {
    const next = open(url);
    let replaced = false;
    next.onclose = () => {
      if (closing || replaced) return;
      replaced = true;
      setTimeout(() => {
        if (closing) return;
        client = start();
        // A failed try ends in onclose again, which plans the next client.
        client.connect().catch(() => undefined);
      }, waitMs);
    };
    return next;
  }

  return {
    connect: () => client.connect(),
    close: () => {
      closing = true;
      client.close();
    },
    incr: (key) => client.incr(key),
    expire: (key, seconds) => client.expire(key, seconds),
    set: (key, value, ...options) => client.set(key, value, ...options),
    get: (key) => client.get(key),
    exists: (key) => client.exists(key),
    del: (key) => client.del(key),
  };
}
