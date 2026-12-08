import { RedisClient } from "bun";
import { reportError } from "@repo/sentry";

/**
 * Shared Redis (Valkey) for state that must hold across rest-api replicas:
 * the security lockouts (lib/shared-attempt-limiter.ts,
 * middleware/security/brute-force.ts) and the once-only claims (claimOnce).
 * Off until index.ts calls configureSharedRedis with REDIS_URL; tests never
 * do, so they stay in-process.
 *
 * Every call has a short timeout and throws on any failure, so a caller can
 * fall back to its in-process counter: a Redis outage limits per replica
 * again, it never opens the limit or fails the request.
 */

const TIMEOUT_MS = 500;
/** After a failure, skip Redis this long, so an outage doesn't add TIMEOUT_MS to every request. */
const BACKOFF_MS = 5_000;

let client: RedisClient | null = null;
// Per client: a reconfigure must not wait on the old client's connect.
const connecting = new WeakMap<RedisClient, Promise<void>>();
let failing = false;
let skipUntil = 0;

export function configureSharedRedis(url: string | undefined): void {
  // No offline queue: during an outage a command fails at once (and the caller
  // falls back) instead of piling up.
  skipUntil = 0;
  failing = false;
  client?.close();
  client = url ? new RedisClient(url, { enableOfflineQueue: false, connectionTimeout: TIMEOUT_MS }) : null;
}

export function sharedRedisEnabled(): boolean {
  return client !== null;
}

async function run<T>(c: RedisClient, command: () => Promise<T>): Promise<T> {
  if (!c.connected) {
    let pending = connecting.get(c);
    if (!pending) {
      pending = c.connect().finally(() => connecting.delete(c));
      connecting.set(c, pending);
    }
    await pending;
  }
  return command();
}

/** One command (`EVAL`, `GET`, ...). Throws when Redis is off, down or slow. */
export async function redisSend(command: string, args: string[]): Promise<unknown> {
  const c = client;
  if (!c) throw new Error("shared redis not configured");
  if (Date.now() < skipUntil) throw new Error("shared redis backing off");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`redis ${command} timed out`)), TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([run(c, () => c.send(command, args)), timeout]);
    failing = false;
    return result;
  } catch (error) {
    // Once per outage, not once per request.
    if (!failing) reportError(error, "rest-api.shared-redis");
    failing = true;
    skipUntil = Date.now() + BACKOFF_MS;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** EVAL with KEYS and ARGV. */
export function redisEval(script: string, keys: string[], args: (string | number)[]): Promise<unknown> {
  return redisSend("EVAL", [script, String(keys.length), ...keys, ...args.map(String)]);
}

/**
 * `SET key 1 NX PX ttlMs`: true when this call claimed the key, false when it
 * was already taken, null when shared Redis is off or failed (the caller then
 * uses its in-process check).
 */
export async function claimOnce(key: string, ttlMs: number): Promise<boolean | null> {
  if (!sharedRedisEnabled()) return null;
  try {
    return (await redisSend("SET", [key, "1", "NX", "PX", String(ttlMs)])) !== null;
  } catch {
    return null;
  }
}

/** Gives a claimOnce key back. Best effort. */
export function releaseClaim(key: string): void {
  if (sharedRedisEnabled()) redisSend("DEL", [key]).catch(() => {});
}

/** Moves a claimOnce key's expiry to `ttlMs` from now. Best effort. */
export function extendClaim(key: string, ttlMs: number): void {
  if (sharedRedisEnabled()) redisSend("PEXPIRE", [key, String(ttlMs)]).catch(() => {});
}
