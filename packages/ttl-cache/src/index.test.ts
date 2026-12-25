import { describe, expect, it } from "bun:test";
import { TtlCache } from "./index";

/** Injectable clock so the TTL assertions don't need real sleeps. */
function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("TtlCache", () => {
  it("returns undefined for an unknown key and the value while warm", () => {
    const cache = new TtlCache<string>({ ttlMs: 1000 });
    expect(cache.get("a")).toBeUndefined();
    cache.set("a", "node-1");
    expect(cache.get("a")).toBe("node-1");
  });

  it("expires entries once the TTL has elapsed", () => {
    const clock = fakeClock();
    const cache = new TtlCache<string>({ ttlMs: 1000, now: clock.now });
    cache.set("a", "node-1");

    clock.advance(999);
    expect(cache.get("a")).toBe("node-1");

    clock.advance(2);
    expect(cache.get("a")).toBeUndefined();
  });

  it("caches a negative result distinguishably, on its own shorter TTL", () => {
    const clock = fakeClock();
    const cache = new TtlCache<string>({ ttlMs: 1000, negativeTtlMs: 100, now: clock.now });
    cache.set("bad", null);

    // null is a cached miss; undefined is "not cached at all". The difference
    // is the whole point — it's what stops a bad key hammering Supabase.
    expect(cache.get("bad")).toBeNull();

    clock.advance(101);
    expect(cache.get("bad")).toBeUndefined();
  });

  it("evicts oldest-first once maxEntries is reached", () => {
    const cache = new TtlCache<string>({ ttlMs: 10_000, maxEntries: 2 });
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("c", "3");

    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe("2");
    expect(cache.get("c")).toBe("3");
  });

  it("overwriting an existing key does not evict another entry", () => {
    const cache = new TtlCache<string>({ ttlMs: 10_000, maxEntries: 2 });
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("a", "1-updated");

    expect(cache.get("a")).toBe("1-updated");
    expect(cache.get("b")).toBe("2");
  });

  describe("with a limit in bytes", () => {
    const lengths = (max: number, options: { ttlMs?: number; now?: () => number } = {}) =>
      new TtlCache<string>({ ttlMs: 10_000, bytes: { max, of: (value) => value.length }, ...options });

    it("drops the oldest entries until a new one fits, keys included", () => {
      const cache = lengths(100);
      cache.set("a", "x".repeat(39));
      cache.set("b", "x".repeat(39));
      expect(cache.stats().bytes).toBe(80);
      cache.set("c", "x".repeat(59));

      expect(cache.get("a")).toBeUndefined();
      expect(cache.get("b")).toHaveLength(39);
      expect(cache.stats().bytes).toBe(100);
    });

    it("doesn't keep a value that is bigger than the whole limit, and drops nothing for it", () => {
      const cache = lengths(100);
      cache.set("a", "small");
      cache.set("b", "x".repeat(100));
      expect(cache.get("b")).toBeUndefined();
      expect(cache.get("a")).toBe("small");
    });

    it("keeps the count right when entries are replaced, removed, expire or are cleared", () => {
      const clock = fakeClock();
      const cache = lengths(100, { ttlMs: 1000, now: clock.now });
      cache.set("a", "12345");
      cache.set("a", "123");
      expect(cache.stats().bytes).toBe(4);
      cache.set("b", null);
      expect(cache.stats().bytes).toBe(5);
      cache.delete("a");
      cache.delete("a");
      expect(cache.stats().bytes).toBe(1);
      clock.advance(1001);
      cache.get("b");
      expect(cache.stats().bytes).toBe(0);
      cache.set("c", "123");
      cache.clear();
      expect(cache.stats().bytes).toBe(0);
    });
  });

  describe("fetch", () => {
    it("calls the loader once and serves the rest from cache", async () => {
      const cache = new TtlCache<string>({ ttlMs: 1000 });
      let calls = 0;
      const loader = async () => {
        calls++;
        return "node-1";
      };

      for (let i = 0; i < 100; i++) {
        expect(await cache.fetch("k", loader)).toBe("node-1");
      }
      expect(calls).toBe(1);
    });

    it("re-loads after the TTL expires", async () => {
      const clock = fakeClock();
      const cache = new TtlCache<string>({ ttlMs: 1000, now: clock.now });
      let calls = 0;
      const loader = async () => {
        calls++;
        return "node-1";
      };

      await cache.fetch("k", loader);
      clock.advance(1001);
      await cache.fetch("k", loader);

      expect(calls).toBe(2);
    });

    describe("a value that is dropped while it loads", () => {
      const ways: [string, (cache: TtlCache<string>) => void][] = [
        ["delete", (cache) => cache.delete("k")],
        ["deleteWhere", (cache) => cache.deleteWhere((key) => key === "k")],
        ["clear", (cache) => cache.clear()],
      ];

      it.each(ways)("isn't kept after %s, and the next one loads again", async (_name, dropIt) => {
        const cache = new TtlCache<string>({ ttlMs: 1000 });
        const old = Promise.withResolvers<string>();
        const fresh = Promise.withResolvers<string>();

        const first = cache.fetch("k", () => old.promise);
        dropIt(cache);
        const second = cache.fetch("k", () => fresh.promise);
        const third = cache.fetch("k", async () => "one load too many");

        // The old one comes in first and changes nothing for the others.
        old.resolve("old");
        expect(await first).toBe("old");
        expect(cache.get("k")).toBeUndefined();
        const fourth = cache.fetch("k", async () => "one load too many");
        fresh.resolve("new");
        expect(await Promise.all([second, third, fourth])).toEqual(["new", "new", "new"]);
        expect(cache.get("k")).toBe("new");
      });

      it("doesn't replace the new one when it comes in later", async () => {
        const cache = new TtlCache<string>({ ttlMs: 1000 });
        const old = Promise.withResolvers<string>();
        const first = cache.fetch("k", () => old.promise);
        cache.delete("k");
        await cache.fetch("k", async () => "new");
        old.resolve("old");
        await first;
        expect(cache.get("k")).toBe("new");
      });
    });

    it("collapses concurrent misses into a single loader call", async () => {
      const cache = new TtlCache<string>({ ttlMs: 1000 });
      let calls = 0;
      const loader = async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return "node-1";
      };

      const results = await Promise.all(Array.from({ length: 20 }, () => cache.fetch("k", loader)));

      expect(calls).toBe(1);
      expect(results.every((r) => r === "node-1")).toBe(true);
    });

    it("caches a null result so a bad key can't amplify", async () => {
      const cache = new TtlCache<string>({ ttlMs: 1000 });
      let calls = 0;
      const loader = async () => {
        calls++;
        return null;
      };

      expect(await cache.fetch("bad", loader)).toBeNull();
      expect(await cache.fetch("bad", loader)).toBeNull();
      expect(calls).toBe(1);
    });

    it("does not cache a thrown error — a Supabase blip must not become an outage", async () => {
      const cache = new TtlCache<string>({ ttlMs: 1000 });
      let calls = 0;
      const failing = async (): Promise<string | null> => {
        calls++;
        throw new Error("supabase unreachable");
      };

      await expect(cache.fetch("k", failing)).rejects.toThrow("supabase unreachable");
      await expect(cache.fetch("k", failing)).rejects.toThrow("supabase unreachable");
      expect(calls).toBe(2);

      // And a later success still lands.
      expect(await cache.fetch("k", async () => "node-1")).toBe("node-1");
    });
  });

  it("reports hit rate", async () => {
    const cache = new TtlCache<string>({ ttlMs: 1000 });
    await cache.fetch("k", async () => "v");
    await cache.fetch("k", async () => "v");
    await cache.fetch("k", async () => "v");

    const stats = cache.stats();
    expect(stats.size).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(2);
    expect(stats.hitRate).toBeCloseTo(2 / 3);
  });

  it("deleteWhere drops the matching keys only", () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 });
    cache.set("g1:a", 1);
    cache.set("g1:b", 2);
    cache.set("g2:a", 3);
    cache.deleteWhere((key) => key.startsWith("g1:"));
    expect(cache.get("g1:a")).toBeUndefined();
    expect(cache.get("g1:b")).toBeUndefined();
    expect(cache.get("g2:a")).toBe(3);
  });

  it("set accepts a per-entry ttl or an absolute expiry", () => {
    const clock = fakeClock();
    const cache = new TtlCache<string>({ ttlMs: 1000, now: clock.now });
    cache.set("short", "a", { ttlMs: 10 });
    cache.set("abs", "b", { expiresAt: clock.now() + 5000 });
    cache.set("default", "c");
    clock.advance(11);
    expect(cache.get("short")).toBeUndefined();
    expect(cache.get("abs")).toBe("b");
    expect(cache.get("default")).toBe("c");
    clock.advance(1000);
    expect(cache.get("default")).toBeUndefined();
    expect(cache.get("abs")).toBe("b");
  });
});
