/**
 * A bounded per-process TTL cache, shared by rest-api, ws-server,
 * obs-auto-switcher, twitch-assets and the Discord bot. One implementation
 * instead of one per call site.
 *
 * Started life in rest-api: every `/api/nodes/*` request used to cost an
 * uncached Supabase round trip just to resolve the caller's API key — at the
 * node agent's poll rate that was ~45k requests/day against
 * `obs_node_api_keys` alone, and Supabase meters egress per request rather
 * than per byte.
 *
 * Two deliberate choices:
 *
 * - Expiry is lazy (checked on read) rather than swept on an interval, so there
 *   is no timer to leak and no work done for keys nobody asks about again.
 * - Eviction is oldest-insertion-first once `maxEntries` is reached. Close
 *   enough to LRU for entries that all expire anyway, and it bounds memory
 *   against a caller hammering the endpoint with random keys.
 *
 * Misses are cacheable too (`negativeTtlMs`). Without that, a wrong or revoked
 * key retried in a hot loop is an uncapped Supabase amplifier — the exact
 * failure mode the cache exists to prevent, one tier down.
 */

interface Entry<V> {
  /** `null` is a cached negative result, not an absent entry. */
  value: V | null;
  expiresAt: number;
  /** Counts toward `maxBytes`. 0 when the cache has no such limit. */
  bytes: number;
}

export interface TtlCacheOptions<V = unknown> {
  /** How long a successful lookup stays warm. */
  ttlMs: number;
  /** How long a `null` lookup stays warm. Defaults to `ttlMs`. */
  negativeTtlMs?: number;
  maxEntries?: number;
  /**
   * A limit on memory, for values that differ a lot in size: all keys and values
   * together stay under `max`. `of` says how big a value is. A value that is
   * bigger than `max` by itself is not kept.
   */
  bytes?: { max: number; of: (value: V) => number };
  /** Injectable clock. Tests advance this instead of sleeping. */
  now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 5000;

export class TtlCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly inFlight = new Map<string, Promise<V | null>>();
  private readonly ttlMs: number;
  private readonly negativeTtlMs: number;
  private readonly maxEntries: number;
  private readonly byteLimit: TtlCacheOptions<V>["bytes"];
  private readonly now: () => number;
  private totalBytes = 0;

  private hits = 0;
  private misses = 0;

  constructor(options: TtlCacheOptions<V>) {
    this.ttlMs = options.ttlMs;
    this.negativeTtlMs = options.negativeTtlMs ?? options.ttlMs;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.byteLimit = options.bytes;
    this.now = options.now ?? Date.now;
  }

  /**
   * `undefined` means "not cached, go ask". A cached negative reads back as
   * `null`, which is why this can't just return `V | undefined`.
   */
  get(key: string): V | null | undefined {
    const hit = this.entries.get(key);
    if (!hit) {
      this.misses++;
      return undefined;
    }
    if (hit.expiresAt <= this.now()) {
      this.drop(key);
      this.misses++;
      return undefined;
    }
    this.hits++;
    return hit.value;
  }

  /**
   * `options` overrides the TTL for this one entry: `ttlMs` from now, or an
   * absolute `expiresAt` (a row's own expiry from the database, say).
   */
  set(key: string, value: V | null, options: { ttlMs?: number; expiresAt?: number } = {}): void {
    const bytes = this.byteLimit ? key.length + (value === null ? 0 : this.byteLimit.of(value)) : 0;
    if (this.byteLimit) {
      this.drop(key);
      if (bytes > this.byteLimit.max) return;
      while (this.totalBytes + bytes > this.byteLimit.max) this.deleteOldest();
    }
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) this.deleteOldest();
    const ttl = options.ttlMs ?? (value === null ? this.negativeTtlMs : this.ttlMs);
    this.entries.set(key, { value, expiresAt: options.expiresAt ?? this.now() + ttl, bytes });
    this.totalBytes += bytes;
  }

  private deleteOldest(): void {
    const oldest = this.entries.keys().next();
    if (!oldest.done) this.drop(oldest.value);
  }

  private drop(key: string): void {
    this.totalBytes -= this.entries.get(key)?.bytes ?? 0;
    this.entries.delete(key);
  }

  /**
   * For a value that changed. A `fetch` that is loading right now may still
   * have read the old one, so what it brings isn't kept, and the next `fetch`
   * loads again.
   */
  delete(key: string): void {
    this.drop(key);
    this.inFlight.delete(key);
  }

  /** `delete` for every key that matches, e.g. all commands of one guild. */
  deleteWhere(predicate: (key: string) => boolean): void {
    for (const key of [...this.entries.keys(), ...this.inFlight.keys()]) {
      if (predicate(key)) this.delete(key);
    }
  }

  /** `delete` for every key. */
  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.totalBytes = 0;
  }

  /**
   * Read-through with stampede protection: N concurrent requests arriving on a
   * cold key produce one `loader()` call, not N. Matters on process start, when
   * every in-flight request misses at once.
   *
   * A throwing `loader` is not cached — the next caller retries. Caching a
   * transient Supabase error for the full TTL would turn a blip into an outage.
   */
  async fetch(key: string, loader: () => Promise<V | null>): Promise<V | null> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const isCurrent = () => this.inFlight.get(key) === promise;
    const promise: Promise<V | null> = loader()
      .then((value) => {
        if (isCurrent()) this.set(key, value);
        return value;
      })
      .finally(() => {
        if (isCurrent()) this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  /** For the periodic hit-rate log — see how the caches are actually doing. */
  stats(): { size: number; bytes?: number; hits: number; misses: number; hitRate: number } {
    const total = this.hits + this.misses;
    return {
      size: this.entries.size,
      ...(this.byteLimit && { bytes: this.totalBytes }),
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }
}
