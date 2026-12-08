import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { configureSharedRedis } from "@/lib/redis";
import { SharedAttemptLimiter } from "@/lib/shared-attempt-limiter";
import { bruteForceProtection } from "@/middleware/security/brute-force";

/**
 * The security lockouts are shared across rest-api replicas through Redis
 * (SWIRL-422). A Redis outage must fall back to the in-process counter:
 * limited per replica, never open, never a failed request.
 */

const LIMIT = [{ key: "user:1", limit: 2 }];

afterAll(() => configureSharedRedis(undefined));

describe("SharedAttemptLimiter without Redis", () => {
  beforeEach(() => configureSharedRedis(undefined));

  test("counts in-process like AttemptLimiter", async () => {
    const limiter = new SharedAttemptLimiter("t-local", { windowMs: 60_000 });
    expect(await limiter.take(LIMIT)).toBeNull();
    expect(await limiter.take(LIMIT)).toBeNull();
    expect(await limiter.take(LIMIT)).toBeGreaterThan(0);
    await limiter.refund(["user:1"]);
    expect(await limiter.take(LIMIT)).toBeNull();
  });
});

describe("SharedAttemptLimiter with Redis down", () => {
  beforeEach(() => configureSharedRedis("redis://127.0.0.1:1"));

  test("falls back to the in-process counter, still refusing over the limit", async () => {
    const limiter = new SharedAttemptLimiter("t-down", { windowMs: 60_000 });
    expect(await limiter.take(LIMIT)).toBeNull();
    expect(await limiter.take(LIMIT)).toBeNull();
    expect(await limiter.take(LIMIT)).toBeGreaterThan(0);
    expect(await limiter.windowEndsAt("user:1")).toBeGreaterThan(Date.now());
  });

  test("the 401 lockout still blocks per process", async () => {
    const app = new Hono();
    app.use("*", bruteForceProtection({ maxAttempts: 2 }));
    app.get("/api/x", (c) => c.json({}, 401));
    const hit = () => app.request("/api/x", { headers: { "cf-connecting-ip": "203.0.113.9" } });
    expect((await hit()).status).toBe(401);
    expect((await hit()).status).toBe(401);
    expect((await hit()).status).toBe(429);
  });
});

// Real Valkey/Redis, only when REDIS_URL is set: two limiters with one name
// stand in for two replicas.
describe.skipIf(!process.env.REDIS_URL)("SharedAttemptLimiter over redis", () => {
  beforeEach(() => configureSharedRedis(process.env.REDIS_URL));

  test("two replicas share one count", async () => {
    const name = `t-shared-${crypto.randomUUID()}`;
    const a = new SharedAttemptLimiter(name, { windowMs: 60_000 });
    const b = new SharedAttemptLimiter(name, { windowMs: 60_000 });
    expect(await a.take(LIMIT)).toBeNull();
    expect(await b.take(LIMIT)).toBeNull();
    expect(await a.take(LIMIT)).toBeGreaterThan(0);
    expect(await b.take(LIMIT)).toBeGreaterThan(0);
    const end = await a.windowEndsAt("user:1");
    expect(end).toBe(await b.windowEndsAt("user:1"));
    await b.refund(["user:1"]);
    expect(await a.take(LIMIT)).toBeNull();
  });
});
