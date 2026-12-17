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
    async set(key, value, ...options) {
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      ttl.set(key, Number(options[options.indexOf("EX") + 1]));
      return "OK";
    },
    async get(key) {
      return values.get(key) ?? null;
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
    await limits.rememberSentMessage("m1", "b1", 1);
    expect(await limits.isOwnMessage("m1")).toBe(true);
    expect(store.ttl.get("wf:sent:m1")).toBe(300);
  });

  test("chat right after our send counts one level deeper", async () => {
    const limits = createRateLimits(memoryStore());
    expect(await limits.chainDepthFor("b1", 0)).toBe(0);
    await limits.rememberSentMessage("m1", "b1", 2);
    expect(await limits.chainDepthFor("b1", 0)).toBe(3);
    expect(await limits.chainDepthFor("b2", 0)).toBe(0);
  });

  test("cooldowns: global and per person", async () => {
    const limits = createRateLimits(memoryStore());
    const cd = { globalSeconds: 0, userSeconds: 60 };
    expect(await limits.passCooldown("w", "u1", cd)).toBe(true);
    expect(await limits.passCooldown("w", "u1", cd)).toBe(false);
    expect(await limits.passCooldown("w", "u2", cd)).toBe(true);
    const global = { globalSeconds: 30, userSeconds: 0 };
    expect(await limits.passCooldown("g", "u1", global)).toBe(true);
    expect(await limits.passCooldown("g", "u2", global)).toBe(false);
    expect(await limits.passCooldown("free", "u1", { globalSeconds: 0, userSeconds: 0 })).toBe(true);
  });
});
