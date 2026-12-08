// middleware/security/brute-force.ts
import type { Context, Next } from "hono";
import { TtlCache } from "@repo/ttl-cache";
import { clientIp } from "@/middleware/security/client-ip";
import { logSecurityEvent } from "@/middleware/security/utils";
import { redisEval, redisSend, sharedRedisEnabled } from "@/lib/redis";

/**
 * Brute force protection: counts 401s per client IP and blocks the IP once it
 * reaches `maxAttempts` inside one window.
 *
 * Two caches, each with its own TTL:
 * - `failures`: a fixed-window counter, `windowMs` from the first 401.
 * - `blocks`: one entry per blocked IP that lives for the full
 *   `blockDurationMs`, however long ago the window opened.
 *
 * Only a request that authenticated (a 2xx with `c.get("user")` set by
 * `supabaseAuth()`) clears the counter. Other 2xx responses, such as a public
 * route, leave it alone.
 *
 * With shared Redis (REDIS_URL) the counter and the block live there
 * (`bf:fail:<ip>`, `bf:block:<ip>`), so all replicas share one limit. Without
 * it, or when a Redis call fails, the TtlCaches below count per process:
 * N replicas allow N times the limit, never more.
 */

/** Count one 401; at the limit, block for the block duration and drop the counter. Returns the count. */
const FAIL = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if c >= tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], ARGV[3], 'PX', ARGV[4])
  redis.call('DEL', KEYS[1])
end
return c`;

interface BruteForceOptions {
  maxAttempts: number;
  windowMs: number;
  blockDurationMs: number;
  /** Injectable clock. Tests advance this instead of sleeping. */
  now: () => number;
}

// Bounds memory against many distinct IPs; the oldest entry goes first.
const MAX_TRACKED_IPS = 50_000;

// Routes that prove the caller another way (Twitch's HMAC signature, bearer
// secrets, node API keys). Their callers are a handful of fixed machines, so
// a lockout here could only ever block Twitch or our own nodes (SW-482).
//
// "/api/obs-plugin/" is the OBS plugin with its plugin token (SWIRL-219). A
// revoked plugin gets 401s; counting them would lock the phone app on the
// same IP out of /api/live, and one bad OBS on a cloud node would lock out
// every OBS on it. The plugin routes have their own limits
// (modules/obs-plugin/sessions.ts).
const EXEMPT_PREFIXES = ["/webhooks/", "/internal/", "/api/obs-nodes", "/api/ingest-nodes", "/api/obs-plugin/"];

export function bruteForceProtection(options: Partial<BruteForceOptions> = {}) {
  const config: BruteForceOptions = {
    maxAttempts: 10,
    windowMs: 15 * 60 * 1000, // 15 minutes
    blockDurationMs: 60 * 60 * 1000, // 1 hour
    now: Date.now,
    ...options,
  };

  const failures = new TtlCache<{ count: number }>({
    ttlMs: config.windowMs,
    maxEntries: MAX_TRACKED_IPS,
    now: config.now,
  });
  // The value is the block's end time, for Retry-After.
  const blocks = new TtlCache<number>({
    ttlMs: config.blockDurationMs,
    maxEntries: MAX_TRACKED_IPS,
    now: config.now,
  });

  return async (c: Context, next: Next) => {
    if (EXEMPT_PREFIXES.some((prefix) => c.req.path.startsWith(prefix))) {
      await next();
      return;
    }

    const ip = clientIp(c);

    const blockedUntil = await readBlock(ip);
    if (blockedUntil !== null) {
      const waitSeconds = Math.max(1, Math.ceil((blockedUntil - config.now()) / 1000));

      c.header("Retry-After", waitSeconds.toString());
      return c.json(
        {
          error: "Too many failed attempts",
          message: `Your IP has been temporarily blocked due to multiple failed authentication attempts. Try again in ${Math.ceil(waitSeconds / 60)} minutes.`,
          retryAfter: waitSeconds,
        },
        429,
      );
    }

    await next();

    if (c.res.status === 401) {
      // Read after next(), so concurrent requests from one IP all count.
      const until = config.now() + config.blockDurationMs;
      const count = await countFailure(ip, until);

      if (count >= config.maxAttempts) {
        logSecurityEvent("ip_blocked_brute_force", {
          ip,
          attempts: count,
          blocked_until: new Date(until).toISOString(),
        });
      }
    } else if (c.res.ok && c.get("user")) {
      clearFailures(ip);
    }
  };

  async function readBlock(ip: string): Promise<number | null> {
    if (sharedRedisEnabled()) {
      try {
        const raw = await redisSend("GET", [`bf:block:${ip}`]);
        if (raw !== null && raw !== undefined) {
          const until = Number(raw);
          // Keep a copy, so the block holds here if Redis goes away.
          blocks.set(ip, until, { expiresAt: until });
          return until;
        }
      } catch {}
    }
    // Also honours a block set in-process while Redis was down.
    return blocks.get(ip) ?? null;
  }

  async function countFailure(ip: string, until: number): Promise<number> {
    if (sharedRedisEnabled()) {
      try {
        const count = Number(
          await redisEval(FAIL, [`bf:fail:${ip}`, `bf:block:${ip}`], [config.windowMs, config.maxAttempts, until, config.blockDurationMs]),
        );
        // Also block here, so an outage right after doesn't lift it.
        if (count >= config.maxAttempts) blocks.set(ip, until, { expiresAt: until });
        return count;
      } catch {}
    }
    const entry = failures.get(ip);
    const count = entry ? ++entry.count : 1;
    if (!entry) failures.set(ip, { count });
    if (count >= config.maxAttempts) {
      blocks.set(ip, until, { expiresAt: until });
      failures.delete(ip);
    }
    return count;
  }

  /** Fire and forget: an authenticated request never waits on Redis for this. */
  function clearFailures(ip: string): void {
    failures.delete(ip);
    if (sharedRedisEnabled()) redisSend("DEL", [`bf:fail:${ip}`]).catch(() => {});
  }
}
