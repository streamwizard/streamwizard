import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { TokenBucketLimiter } from "@/lib/token-bucket";

// How an ingest node's lookups of sessions by wire id are limited and
// answered. One instance per kind of session (phone, OBS plugin), so one kind
// can't use up the other's counters. All of it is per rest-api replica.

/** The lookups a node may do per second, valid ones included. Real use stays far below it. */
export const NODE_REQUEST_RATE = { ratePerSecond: 30, burst: 100 };

const MISS_LIMIT = 60;
const MISS_WINDOW_MS = 10 * 60 * 1000;
/** Longer than the time between two checks of a running session, which starts it again. */
const SERVED_TTL_MS = 60 * 60 * 1000;

/**
 * Why there is no session to give.
 * - `revoked`: there was one, and it may not go on (it ended, was revoked or
 *   expired, or its account has no access any more).
 * - `unknown`: this node has no session with that id.
 */
export type NoSession = "revoked" | "unknown";

export type NodeLookupResult<T> =
  | { ok: true; session: T }
  /** The node ends the stream on `revoked`, and lets it go on after everything else. */
  | { ok: false; reason: "revoked" | "failed" }
  | { ok: false; reason: "too_many_misses" | "too_many_requests"; retryAfterSeconds: number };

export class NodeLookupLimits {
  /** Counted before the database read. A refused request is not a miss. */
  private readonly requests = new TokenBucketLimiter(NODE_REQUEST_RATE);
  /**
   * Unknown ids per node, as an alarm for a node that tries ids: 60 in 10
   * minutes from the first one. After that an unknown id gets a 429, which is
   * not counted, and the first one in a window is reported.
   *
   * Only unknown ids: a session the node may serve is always served, and one
   * that may not go on is always answered as revoked, however many others the
   * node got wrong.
   */
  private readonly misses = new AttemptLimiter({ windowMs: MISS_WINDOW_MS });
  /** Node -> end of the miss window that was reported. */
  private readonly reportedWindows = new TtlCache<number>({ ttlMs: MISS_WINDOW_MS });
  /**
   * The sessions each node was given. Deleting a stream key, a plugin instance
   * or an account deletes the sessions with it: to a node that has one running,
   * that is a revoked session, not an unknown one.
   */
  private readonly served = new TtlCache<true>({ ttlMs: SERVED_TTL_MS, maxEntries: 20_000 });

  /** `action` tags the reports, `what` names the kind of session in them. */
  constructor(private readonly options: { action: string; what: string }) {}

  /**
   * One lookup by a node. `wireId` is null when the path held no wire id, which
   * counts as an unknown one. `find` throws when it can't tell: that is
   * reported and answered as `failed`.
   */
  async lookup<T extends object>(
    nodeId: string,
    wireId: string | null,
    find: (wireId: string) => Promise<T | NoSession>,
  ): Promise<NodeLookupResult<T>> {
    const wait = this.requests.take(nodeId);
    if (wait !== null) return { ok: false, reason: "too_many_requests", retryAfterSeconds: wait };

    let found: T | NoSession;
    try {
      found = wireId === null ? "unknown" : await find(wireId);
    } catch (err) {
      reportThrottled(err, this.options.action, { nodeId, sessionId: wireId ?? undefined });
      return { ok: false, reason: "failed" };
    }
    // Counted right after the read, with no await in between, so parallel
    // lookups can't slip past the limit.
    const servedKey = `${nodeId} ${wireId}`;
    if (found === "unknown" && !this.served.get(servedKey)) return this.countMiss(nodeId);
    if (found === "unknown" || found === "revoked") return { ok: false, reason: "revoked" };
    this.served.set(servedKey, true);
    return { ok: true, session: found };
  }

  private countMiss(nodeId: string): NodeLookupResult<never> {
    const wait = this.misses.take([{ key: nodeId, limit: MISS_LIMIT }]);
    // The node remembers a revoked id for a moment and doesn't ask again.
    if (wait === null) return { ok: false, reason: "revoked" };

    const windowEnd = this.misses.windowEndsAt(nodeId);
    if (windowEnd !== null && this.reportedWindows.get(nodeId) !== windowEnd) {
      this.reportedWindows.set(nodeId, windowEnd, { expiresAt: windowEnd });
      // The node only, never the ids it asked for.
      reportError(new Error(`ingest node over its ${this.options.what} miss limit`), `${this.options.action}-misses`, { nodeId });
    }
    return { ok: false, reason: "too_many_misses", retryAfterSeconds: wait };
  }

  /** Tests only. */
  clear(): void {
    this.requests.clear();
    this.misses.clear();
    this.reportedWindows.clear();
    this.served.clear();
  }
}
