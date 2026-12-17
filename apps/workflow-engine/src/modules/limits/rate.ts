/**
 * Small Redis counters and markers. BullMQ's per-group limits are a paid
 * feature, so per-streamer caps are counted here.
 */

/** The few Redis commands we use; Bun's RedisClient fits, tests pass a fake. */
export type CounterStore = {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  set(key: string, value: string, ex: "EX", seconds: number): Promise<unknown>;
  exists(key: string): Promise<boolean>;
};

/** How long we remember a message we sent, to ignore it as a trigger. */
const SENT_MESSAGE_TTL_SECONDS = 5 * 60;

export function createRateLimits(store: CounterStore, now: () => number = Date.now) {
  return {
    /**
     * Counts one run for a streamer in the current minute. True while the
     * count is within `maxPerMinute`.
     */
    async allowRun(userId: string, maxPerMinute: number): Promise<boolean> {
      const minute = Math.floor(now() / 60_000);
      const key = `wf:runs:${userId}:${minute}`;
      const count = await store.incr(key);
      if (count === 1) await store.expire(key, 120);
      return count <= maxPerMinute;
    },

    /** Called after our own chat send, so the message can't start a workflow loop. */
    async rememberSentMessage(messageId: string): Promise<void> {
      await store.set(`wf:sent:${messageId}`, "1", "EX", SENT_MESSAGE_TTL_SECONDS);
    },

    async isOwnMessage(messageId: string): Promise<boolean> {
      return store.exists(`wf:sent:${messageId}`);
    },
  };
}

export type RateLimits = ReturnType<typeof createRateLimits>;
