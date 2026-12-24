import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { TokenBucketLimiter, type TokenBucketOptions } from "@/lib/token-bucket";

// How an ingest node's lookups of sessions by wire id are limited and
// answered. One instance per kind of session (phone, OBS plugin), so one kind
// can't use up the other's counters. All of it is per rest-api replica.

/**
 * The lookups or checks a node may do per second, valid ones included. A node
 * has at most 256 phones, asks for 10 new ids a second and checks a session once
 * a minute, so real use stays far below it.
 */
export const NODE_REQUEST_RATE = { ratePerSecond: 30, burst: 100 };

const MISS_LIMIT = 60;
const MISS_WINDOW_MS = 10 * 60 * 1000;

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
  | { ok: false; reason: "too_many_requests"; retryAfterSeconds: number };

export class NodeLookupLimits {
  /** Counted before the database read. A refused request is not a miss. */
  private readonly requests: TokenBucketLimiter;
  /**
   * Unknown ids per node, as an alarm for a node that tries ids: the first one
   * over 60 in 10 minutes is reported. The answer stays the same. Deleting a
   * stream key, a plugin instance or an account deletes the sessions with it, so
   * an unknown id can be a stream that is still running, and only `revoked` ends
   * that.
   */
  private readonly misses = new AttemptLimiter({ windowMs: MISS_WINDOW_MS });
  /** Node -> end of the miss window that was reported. */
  private readonly reportedWindows = new TtlCache<number>({ ttlMs: MISS_WINDOW_MS });

  /** `action` tags the reports, `what` names the kind of session in them, `rate` is the load limit per node. */
  constructor(private readonly options: { action: string; what: string; rate: TokenBucketOptions }) {
    this.requests = new TokenBucketLimiter(options.rate);
  }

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
    if (found === "unknown") this.countMiss(nodeId);
    // The node remembers a revoked id for a moment and doesn't ask again.
    if (found === "unknown" || found === "revoked") return { ok: false, reason: "revoked" };
    return { ok: true, session: found };
  }

  private countMiss(nodeId: string): void {
    if (this.misses.take([{ key: nodeId, limit: MISS_LIMIT }]) === null) return;
    const windowEnd = this.misses.windowEndsAt(nodeId);
    if (windowEnd === null || this.reportedWindows.get(nodeId) === windowEnd) return;
    this.reportedWindows.set(nodeId, windowEnd, { expiresAt: windowEnd });
    // The node only, never the ids it asked for.
    reportError(new Error(`ingest node over its ${this.options.what} miss limit`), `${this.options.action}-misses`, { nodeId });
  }

  /** Tests only. */
  clear(): void {
    this.requests.clear();
    this.misses.clear();
    this.reportedWindows.clear();
  }
}
