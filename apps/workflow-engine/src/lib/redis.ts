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

/** Plain commands for our own counters and markers (rate limits, sent message ids). */
export function createCommandClient(url: string): RedisClient {
  return new RedisClient(url, { autoReconnect: true, enableOfflineQueue: false });
}
