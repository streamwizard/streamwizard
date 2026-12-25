import type { CounterStore } from "./rate";

/** The counter store in memory, for tests. `ttl` holds the last expiry set per key. */
export function memoryStore(): CounterStore & { ttl: Map<string, number> } {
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
    async del(key) {
      values.delete(key);
    },
  };
}
