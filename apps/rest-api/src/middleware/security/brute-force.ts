// middleware/security/brute-force.ts
import { createHash } from "node:crypto";
import type { Context, Next } from "hono";
import { TtlCache } from "@repo/ttl-cache";
import { clientIp } from "@/middleware/security/client-ip";
import { logSecurityEvent } from "@/middleware/security/utils";

/**
 * Brute force protection: per client IP, counts the distinct credentials that
 * got a 401 and blocks the IP once it reaches `maxAttempts` inside one window.
 *
 * Distinct, not every 401 (SWIRL-409): phones behind carrier NAT share one IP,
 * so one broken client resending the same bad token must not lock out every
 * user on it. A credential is the Authorization header plus the Supabase auth
 * cookies, which supabase-js checks instead of the header when both are sent;
 * other cookies (Cloudflare, analytics) stay out. Only a short SHA-256
 * fingerprint is kept. An expired bearer JWT without auth cookies is not
 * counted at all: it can never authenticate, whatever its signature.
 * Every non-exempt route authenticates through supabaseAuth(); a route with
 * its own credential header would need that header in the fingerprint.
 *
 * Two caches, each with its own TTL:
 * - `failures`: a fixed-window set of fingerprints, `windowMs` from the first 401.
 * - `blocks`: one entry per blocked IP that lives for the full
 *   `blockDurationMs`, however long ago the window opened.
 *
 * Only a request that authenticated (a 2xx with `c.get("user")` set by
 * `supabaseAuth()`) clears the counter. Other 2xx responses, such as a public
 * route, leave it alone.
 *
 * Per process, like every TtlCache: N replicas allow N times the limit.
 */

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
// The OBS plugin sends its own plugin token to /api/obs-plugin/, and those
// routes have their own limits, per address and per token (modules/obs-plugin).
// A plugin whose token was turned off keeps getting 401s. They don't count
// here, so the phone app at the same address keeps working, and so does every
// other OBS on the same Cloud OBS node.
const EXEMPT_PREFIXES = ["/webhooks/", "/internal/", "/api/obs-nodes", "/api/ingest-nodes", "/api/obs-plugin/"];

// @supabase/ssr's session cookie, chunked as `.0`, `.1`, ... when large.
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

/** The Supabase auth cookies from a Cookie header, sorted, so their order doesn't matter. */
function supabaseAuthCookies(cookieHeader: string | undefined): string {
  return (cookieHeader ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => SUPABASE_AUTH_COOKIE.test(pair.split("=", 1)[0]!))
    .sort()
    .join("; ");
}

function fingerprint(credential: string): string {
  return createHash("sha256").update(credential).digest("hex").slice(0, 16);
}

/** True for `Bearer <jwt>` whose payload `exp` (seconds) has passed. No signature check. */
function isExpiredBearer(authorization: string | undefined, nowMs: number): boolean {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  const parts = token?.split(".");
  if (!parts || parts.length !== 3) return false;
  try {
    const exp = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"))?.exp;
    return typeof exp === "number" && exp * 1000 <= nowMs;
  } catch {
    return false;
  }
}

export function bruteForceProtection(options: Partial<BruteForceOptions> = {}) {
  const config: BruteForceOptions = {
    maxAttempts: 10,
    windowMs: 15 * 60 * 1000, // 15 minutes
    blockDurationMs: 60 * 60 * 1000, // 1 hour
    now: Date.now,
    ...options,
  };

  // At most maxAttempts fingerprints per IP: reaching it blocks and deletes the entry.
  const failures = new TtlCache<Set<string>>({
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

    const blockedUntil = blocks.get(ip);
    if (blockedUntil !== undefined && blockedUntil !== null) {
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

    const authorization = c.req.header("authorization");
    const authCookies = supabaseAuthCookies(c.req.header("cookie"));
    if (c.res.status === 401 && (authCookies || !isExpiredBearer(authorization, config.now()))) {
      // Read after next(), so concurrent requests from one IP all count.
      let seen = failures.get(ip);
      if (!seen) failures.set(ip, (seen = new Set()));
      seen.add(fingerprint(`${authorization ?? ""}\n${authCookies}`));
      const count = seen.size;

      if (count >= config.maxAttempts) {
        const until = config.now() + config.blockDurationMs;
        blocks.set(ip, until, { expiresAt: until });
        failures.delete(ip);

        logSecurityEvent("ip_blocked_brute_force", {
          ip,
          attempts: count,
          blocked_until: new Date(until).toISOString(),
        });
      }
    } else if (c.res.ok && c.get("user")) {
      failures.delete(ip);
    }
  };
}
