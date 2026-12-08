import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { SharedAttemptLimiter } from "@/lib/shared-attempt-limiter";
import { TokenBucketLimiter } from "@/lib/token-bucket";

// The limits on an ingest node's session lookups by wire id (SWIRL-142,
// SWIRL-180). One instance per kind of session (phone, OBS plugin), so each
// kind has its own counters and one can't use up the other's.

const MISS_LIMIT = 60;
const MISS_WINDOW_MS = 10 * 60 * 1000;
const REQUESTS_PER_SECOND = 30;
const REQUEST_BURST = 100;

/** What a lookup that found nothing answers: 404, or 429 over the miss limit. */
export type LookupMiss =
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "too_many_misses"; retryAfterSeconds: number };

export interface NodeLookupLimitsOptions {
  /** Unique per instance: namespaces the shared miss counters in Redis. */
  name: string;
  /** The message of the once-per-window report when a node goes over the miss limit. */
  reportMessage: string;
  /** The report's tag. */
  reportTag: string;
}

export class NodeLookupLimits {
  /**
   * Lookups that find nothing, per node, as an alarm for a node probing wire
   * ids. 60 per 10-minute fixed window, from the first miss, shared by all
   * rest-api replicas through Redis (per replica without it). Only misses
   * count: the caller reads the database first and counts a miss right after
   * (the count is atomic, so parallel requests can't slip past). Over the limit a miss gets 429 instead of 404, is not
   * counted and doesn't extend the window, and the first refusal in a window
   * is reported once.
   *
   * A session the node may serve is always served, whatever the miss count:
   * wire ids are 64 random bits, so answering valid ids while a node is over
   * its limit gives a prober nothing, and refusing them would let junk
   * lookups take a node offline for every stream.
   */
  private readonly misses: SharedAttemptLimiter;
  /** Node key -> end of the miss window already reported, so each window reports once. */
  private readonly reportedWindows = new TtlCache<number>({ ttlMs: MISS_WINDOW_MS });
  /**
   * Load limit, per node, on every lookup (valid ones too), checked before
   * the database read: 30 a second, bursts of 100, per rest-api replica. A
   * refused request is not a miss.
   */
  private readonly requests = new TokenBucketLimiter({ ratePerSecond: REQUESTS_PER_SECOND, burst: REQUEST_BURST });

  constructor(private readonly options: NodeLookupLimitsOptions) {
    this.misses = new SharedAttemptLimiter(options.name, { windowMs: MISS_WINDOW_MS });
  }

  /** Takes one request for the node. null when allowed, else the seconds to wait. */
  takeRequest(nodeId: string): number | null {
    return this.requests.take(`node:${nodeId}`);
  }

  /**
   * Counts a miss, or refuses it over the limit. The count is atomic (one
   * Redis script, or synchronous in-process), so parallel misses can't slip
   * past; the caller awaits it before answering.
   */
  async countMiss(nodeId: string): Promise<LookupMiss> {
    const nodeKey = `node:${nodeId}`;
    const wait = await this.misses.take([{ key: nodeKey, limit: MISS_LIMIT }]);
    if (wait === null) return { ok: false, reason: "not_found" };

    const windowEnd = await this.misses.windowEndsAt(nodeKey);
    if (windowEnd !== null && this.reportedWindows.get(nodeKey) !== windowEnd) {
      this.reportedWindows.set(nodeKey, windowEnd, { expiresAt: windowEnd });
      // The node id only: never the looked-up wire id, a secret or a key.
      reportError(new Error(this.options.reportMessage), this.options.reportTag, { node_id: nodeId });
    }
    return { ok: false, reason: "too_many_misses", retryAfterSeconds: wait };
  }

  /** Tests only. */
  clear(): void {
    this.misses.clear();
    this.reportedWindows.clear();
    this.requests.clear();
  }
}
