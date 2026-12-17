import { describe, expect, test } from "bun:test";
import { type CounterStore, createRateLimits } from "./rate";

function memoryStore(): CounterStore & { ttl: Map<string, number> } {
  const values = new Map<string, string>();
  const ttl = new Map<string, number>();
  return {
    ttl,
    async incr(key) {
      const next = Number(values.get(key) ?? 0) + 1;
      values.set(key, String(next));
      return next;
    },
    async expire(key, seconds) {
      ttl.set(key, seconds);
    },
    async set(key, value, _ex, seconds) {
      values.set(key, value);
      ttl.set(key, seconds);
    },
    async exists(key) {
      return values.has(key);
    },
  };
}

describe("rate limits", () => {
  test("runs per minute are counted per streamer and per minute", async () => {
    let now = 60_000 * 1000;
    const store = memoryStore();
    const limits = createRateLimits(store, () => now);
    expect(await limits.allowRun("u1", 2)).toBe(true);
    expect(await limits.allowRun("u1", 2)).toBe(true);
    expect(await limits.allowRun("u1", 2)).toBe(false);
    expect(await limits.allowRun("u2", 2)).toBe(true);
    expect([...store.ttl.values()]).toEqual([120, 120]);
    now += 60_000;
    expect(await limits.allowRun("u1", 2)).toBe(true);
  });

  test("sent messages are remembered for five minutes", async () => {
    const store = memoryStore();
    const limits = createRateLimits(store);
    expect(await limits.isOwnMessage("m1")).toBe(false);
    await limits.rememberSentMessage("m1");
    expect(await limits.isOwnMessage("m1")).toBe(true);
    expect(store.ttl.get("wf:sent:m1")).toBe(300);
  });
});
