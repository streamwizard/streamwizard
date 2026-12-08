import { TtlCache } from "@repo/ttl-cache";
import { AttemptLimiter, type AttemptLimit, type AttemptLimiterOptions } from "@/lib/attempt-limiter";
import { redisEval, redisSend, sharedRedisEnabled } from "@/lib/redis";

/**
 * Check every key first; if one is at its limit, count nothing and return the
 * longest remaining window (ms). Otherwise count one attempt on each key, the
 * window opening on its first attempt. One script, so it is atomic across
 * replicas: parallel requests each see the ones before them.
 */
const TAKE = `
local wait = 0
for i, k in ipairs(KEYS) do
  local c = tonumber(redis.call('GET', k) or '0')
  if c >= tonumber(ARGV[i + 1]) then
    local t = redis.call('PTTL', k)
    if t > wait then wait = t end
  end
end
if wait > 0 then return wait end
for _, k in ipairs(KEYS) do
  if redis.call('INCR', k) == 1 then redis.call('PEXPIRE', k, ARGV[1]) end
end
return 0`;

const REFUND = `
for _, k in ipairs(KEYS) do
  if tonumber(redis.call('GET', k) or '0') > 0 then redis.call('DECR', k) end
end
return 0`;

/**
 * AttemptLimiter for security lockouts (bad stream keys, wire-id probing)
 * that must hold across rest-api replicas. With shared Redis the counters
 * live there under `rl:<name>:<key>`; without it, or when a Redis call fails,
 * the in-process AttemptLimiter counts instead (per replica, never open).
 * Same semantics as AttemptLimiter, but async: await `take` before the work
 * it guards.
 */
export class SharedAttemptLimiter {
  private readonly local: AttemptLimiter;
  private readonly windowMs: number;
  /** Keys whose last counted attempt went to the in-process counter (Redis failed), so refund gives it back there. */
  private readonly countedLocally: TtlCache<true>;

  /** `name` must be unique per limiter: it namespaces the Redis keys. */
  constructor(
    private readonly name: string,
    options: AttemptLimiterOptions,
  ) {
    this.local = new AttemptLimiter(options);
    this.windowMs = options.windowMs;
    this.countedLocally = new TtlCache({ ttlMs: options.windowMs, maxEntries: options.maxEntries ?? 10_000 });
  }

  private takeLocal(limits: readonly AttemptLimit[]): number | null {
    const wait = this.local.take(limits);
    if (wait === null) for (const { key } of limits) this.countedLocally.set(key, true);
    return wait;
  }

  private redisKey(key: string): string {
    return `rl:${this.name}:${key}`;
  }

  /** Seconds to wait when refused (nothing counted), null when counted. */
  async take(limits: readonly AttemptLimit[]): Promise<number | null> {
    if (!sharedRedisEnabled()) return this.local.take(limits);
    try {
      const waitMs = Number(
        await redisEval(
          TAKE,
          limits.map((l) => this.redisKey(l.key)),
          [this.windowMs, ...limits.map((l) => l.limit)],
        ),
      );
      if (waitMs > 0) return Math.max(1, Math.ceil(waitMs / 1000));
      for (const { key } of limits) this.countedLocally.delete(key);
      return null;
    } catch {
      return this.takeLocal(limits);
    }
  }

  /** When `key`'s window ends (ms since epoch), null without one. Stable within a window. */
  async windowEndsAt(key: string): Promise<number | null> {
    if (!sharedRedisEnabled()) return this.local.windowEndsAt(key);
    try {
      const at = Number(await redisSend("PEXPIRETIME", [this.redisKey(key)]));
      return at > 0 ? at : null;
    } catch {
      return this.local.windowEndsAt(key);
    }
  }

  async refund(keys: readonly string[]): Promise<void> {
    if (!sharedRedisEnabled()) return this.local.refund(keys);
    // Back to the store that counted it: a refund to the other one would leave the count standing.
    const local = keys.filter((k) => this.countedLocally.get(k));
    const shared = keys.filter((k) => !this.countedLocally.get(k));
    this.local.refund(local);
    if (shared.length === 0) return;
    try {
      await redisEval(REFUND, shared.map((k) => this.redisKey(k)), []);
    } catch {
      // Counted in Redis, can't give it back now: the count stands until its window ends (fails closed).
    }
  }

  /** Tests only (in-process counters). */
  clear(): void {
    this.local.clear();
    this.countedLocally.clear();
  }
}
