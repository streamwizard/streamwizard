import { beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";

mock.module("@/middleware/security/utils", () => ({ logSecurityEvent: async () => {} }));

const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 60 * 60 * 1000;

let bruteForceProtection: typeof import("./brute-force").bruteForceProtection;
let app: Hono;
let clock: number;

beforeAll(async () => {
  ({ bruteForceProtection } = await import("@/middleware/security/brute-force"));
});

beforeEach(() => {
  clock = 1_000_000;
  app = new Hono();
  app.use("*", bruteForceProtection({ maxAttempts: 3, windowMs: WINDOW_MS, blockDurationMs: BLOCK_MS, now: () => clock }));
  app.get("/", (c) => c.json({ message: "StreamWizard API" }));
  app.all("/api/private", (c) => c.json({ error: "Unauthorized" }, 401));
  app.all("/api/public", (c) => c.json({ ok: true }));
  // Same contract as supabaseAuth(): 401 on a bad credential, `user` set on a good one.
  app.get("/api/session", (c) => {
    if (c.req.header("authorization") !== "Bearer valid") return c.json({ error: "Unauthorized" }, 401);
    c.set("user", { id: "user-1" });
    return c.json({ ok: true });
  });
  app.post("/webhooks/twitch/eventsub", (c) => c.body(null, 401));
  app.post("/api/obs-nodes/claim", (c) => c.body(null, 401));
  app.post("/api/ingest-nodes/claim", (c) => c.body(null, 401));
  app.post("/api/obs-plugin/sessions", (c) => c.body(null, 401));
  app.all("/api/live/sessions", (c) => c.json({ error: "Unauthorized" }, 401));
});

async function hit(path: string, headers: Record<string, string>, method = "GET") {
  const res = await app.request(path, { method, headers });
  return res.status;
}

// A new bad credential each call: only distinct credentials count (SWIRL-409).
let tokenSeq = 0;
const badToken = () => `Bearer bad-${++tokenSeq}`;

async function fail(headers: Record<string, string>, times: number) {
  for (let i = 0; i < times; i++) expect(await hit("/api/private", { authorization: badToken(), ...headers })).toBe(401);
}

/** An unsigned JWT; the guard only reads `exp`. */
function jwt(exp: number | undefined, sub: string) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `Bearer ${b64({ alg: "HS256" })}.${b64({ sub, exp })}.sig`;
}

describe("bruteForceProtection (SW-482)", () => {
  it("locks out the Cloudflare client IP, not other clients", async () => {
    await fail({ "cf-connecting-ip": "198.51.100.1" }, 3);
    expect(await hit("/api/public", { "cf-connecting-ip": "198.51.100.1" })).toBe(429);
    expect(await hit("/api/public", { "cf-connecting-ip": "198.51.100.2" })).toBe(200);
  });

  it("ignores X-Forwarded-For and X-Real-IP, so a caller can't lock out someone else", async () => {
    const victim = "203.0.113.7";
    await fail({ "cf-connecting-ip": "198.51.100.3", "x-forwarded-for": victim, "x-real-ip": victim }, 3);
    expect(await hit("/api/public", { "cf-connecting-ip": victim })).toBe(200);
  });

  it("never locks out webhook or node routes, and their 401s don't count", async () => {
    const twitch = { "cf-connecting-ip": "198.51.100.4" };
    for (let i = 0; i < 5; i++) {
      expect(await hit("/webhooks/twitch/eventsub", twitch, "POST")).toBe(401);
      expect(await hit("/api/obs-nodes/claim", twitch, "POST")).toBe(401);
      expect(await hit("/api/ingest-nodes/claim", twitch, "POST")).toBe(401);
    }
    expect(await hit("/api/public", twitch)).toBe(200);
  });
});

describe("bruteForceProtection and the OBS plugin routes", () => {
  it("a plugin's 401s never lock its address out of the phone routes", async () => {
    const home = { "cf-connecting-ip": "198.51.100.20" };
    for (let i = 0; i < 10; i++) {
      expect(await hit("/api/obs-plugin/sessions", { ...home, authorization: badToken() }, "POST")).toBe(401);
    }
    expect(await hit("/api/public", home)).toBe(200);
    // The phone routes at that address still count their own 401s.
    for (let i = 0; i < 3; i++) {
      expect(await hit("/api/live/sessions", { ...home, authorization: badToken() }, "POST")).toBe(401);
    }
    expect(await hit("/api/public", home)).toBe(429);
    // An address the phone routes locked out still reaches the plugin routes.
    expect(await hit("/api/obs-plugin/sessions", home, "POST")).toBe(401);
  });
});

describe("bruteForceProtection block and window (SW-503)", () => {
  const ip = { "cf-connecting-ip": "198.51.100.10" };

  it("keeps the block for the full block duration, past the end of the window", async () => {
    await fail(ip, 3);

    clock += WINDOW_MS + 1;
    expect(await hit("/api/public", ip)).toBe(429);

    clock += BLOCK_MS - WINDOW_MS - 2; // 1 ms before the block ends
    expect(await hit("/api/public", ip)).toBe(429);

    clock += 1;
    expect(await hit("/api/public", ip)).toBe(200);
  });

  it("starts a fresh count once the block ends", async () => {
    await fail(ip, 3);
    clock += BLOCK_MS;
    await fail(ip, 2);
    expect(await hit("/api/public", ip)).toBe(200);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("sends Retry-After with the time left on the block", async () => {
    await fail(ip, 3);
    clock += 30 * 60 * 1000;
    const res = await app.request("/api/public", { headers: ip });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe(String(30 * 60));
  });

  it("does not reset the count on a 200 from an unauthenticated route", async () => {
    await fail(ip, 2);
    expect(await hit("/", ip)).toBe(200);
    expect(await hit("/api/public", ip)).toBe(200);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("resets the count after a successful authentication", async () => {
    await fail(ip, 2);
    expect(await hit("/api/session", { ...ip, authorization: "Bearer valid" })).toBe(200);
    await fail(ip, 2);
    expect(await hit("/api/public", ip)).toBe(200);
  });

  it("counts a bad credential on the authenticated route", async () => {
    for (let i = 0; i < 3; i++) expect(await hit("/api/session", { ...ip, authorization: badToken() })).toBe(401);
    expect(await hit("/api/session", { ...ip, authorization: "Bearer valid" })).toBe(429);
  });

  it("forgets failures once the window passes without a block", async () => {
    await fail(ip, 2);
    clock += WINDOW_MS;
    await fail(ip, 2);
    expect(await hit("/api/public", ip)).toBe(200);
  });

  it("keeps the window fixed from the first failure", async () => {
    await fail(ip, 1);
    clock += WINDOW_MS - 1;
    await fail(ip, 2);
    expect(await hit("/api/public", ip)).toBe(429);
  });
});

describe("bruteForceProtection counts distinct credentials (SWIRL-409)", () => {
  const ip = { "cf-connecting-ip": "198.51.100.30" };
  const nowSec = () => Math.floor(clock / 1000);

  it("one client resending the same bad token never blocks the shared IP", async () => {
    for (let i = 0; i < 50; i++) expect(await hit("/api/session", { ...ip, authorization: "Bearer stale" })).toBe(401);
    expect(await hit("/api/session", { ...ip, authorization: "Bearer valid" })).toBe(200);
  });

  it("still blocks a burst of distinct bad tokens, for every user on the IP", async () => {
    await fail(ip, 3);
    const res = await app.request("/api/session", { headers: { ...ip, authorization: "Bearer valid" } });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe(String(BLOCK_MS / 1000));
  });

  it("does not count expired JWTs, but counts unexpired ones", async () => {
    for (let i = 0; i < 20; i++) {
      expect(await hit("/api/private", { ...ip, authorization: jwt(nowSec() - 1 - i, `u${i}`) })).toBe(401);
    }
    expect(await hit("/api/public", ip)).toBe(200);
    expect(await hit("/api/private", { ...ip, authorization: jwt(nowSec() + 60, "future") })).toBe(401);
    await fail(ip, 2);
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("counts malformed tokens and JWTs without exp", async () => {
    expect(await hit("/api/private", { ...ip, authorization: jwt(undefined, "no-exp") })).toBe(401);
    expect(await hit("/api/private", { ...ip, authorization: "Bearer a.%%%.c" })).toBe(401);
    expect(await hit("/api/private", { ...ip, authorization: "Bearer not-a-jwt" })).toBe(401);
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("counts all requests without a credential as one", async () => {
    for (let i = 0; i < 10; i++) expect(await hit("/api/private", ip)).toBe(401);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(200);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(429);
  });

  const sb = (v: string, extra = "") => `${extra}sb-ref-auth-token=${v}`;

  it("counts distinct Supabase auth cookies behind a fixed bearer", async () => {
    for (let i = 0; i < 3; i++) {
      expect(await hit("/api/private", { ...ip, authorization: "Bearer fixed", cookie: sb(`guess-${i}`) })).toBe(401);
    }
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("counts distinct Supabase auth cookies behind an expired bearer", async () => {
    const expired = jwt(nowSec() - 60, "old");
    for (let i = 0; i < 3; i++) {
      expect(await hit("/api/private", { ...ip, authorization: expired, cookie: sb(`guess-${i}`) })).toBe(401);
    }
    expect(await hit("/api/public", ip)).toBe(429);
  });

  it("counts chunked auth cookies as one credential whatever their order", async () => {
    const chunks = ["sb-ref-auth-token.0=a", "sb-ref-auth-token.1=b"];
    expect(await hit("/api/private", { ...ip, cookie: chunks.join("; ") })).toBe(401);
    expect(await hit("/api/private", { ...ip, cookie: chunks.reverse().join("; ") })).toBe(401);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(200);
  });

  it("ignores unrelated cookies: the same auth cookie with a changing _ga counts once", async () => {
    for (let i = 0; i < 5; i++) {
      expect(await hit("/api/private", { ...ip, cookie: sb("same", `_ga=GA1.${i}; __cf_bm=x${i}; `) })).toBe(401);
    }
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(200);
    await fail(ip, 1);
    expect(await hit("/api/public", ip)).toBe(429);
  });
});
