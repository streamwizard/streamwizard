import { isGuid } from "@repo/schemas/ids";
import { RETENTION_MONTHS, type UnusedProfilesApi } from "@/modules/analytics-retention/client";

/**
 * Deletes analytics profiles after 12 months without activity (privacy policy,
 * section 5). PostHog can't bring one back, so a run:
 *
 * - counts first and logs it, and deletes nothing when the count looks wrong;
 * - asks our own database about every account, and keeps the ones it saw;
 * - deletes in small steps, and at most MAX_PER_RUN profiles.
 */

const MAX_PER_RUN = 100;
const STEP = 20;
/** More than are deleted, so profiles that are kept don't hold up the rest. */
const MAX_LISTED = 1000;

/**
 * A run a day finds a few profiles. More than this part of all of them means
 * that the events stopped coming in, or that the question to PostHog is wrong.
 */
const MAX_UNUSED_SHARE = 0.25;
/** Below this the share says nothing. */
const ALWAYS_FINE = 20;

export interface AnalyticsPurgeDeps {
  posthog: UnusedProfilesApi;
  /** When our own database last saw the account, or null when it has no such account. */
  lastActivity: (userId: string) => Promise<Date | null>;
  now?: () => Date;
}

export interface AnalyticsPurgeResult {
  deleted: number;
  /** Unused in PostHog, but seen by our own database. */
  kept: number;
}

export function createAnalyticsPurge({ posthog, lastActivity, now = () => new Date() }: AnalyticsPurgeDeps) {
  async function isStillUsed(ids: string[], since: Date): Promise<boolean> {
    // The other ids are those of a browser, which our database doesn't know.
    const seen = await Promise.all(ids.filter(isGuid).map(lastActivity));
    return seen.some((at) => at !== null && at >= since);
  }

  return async function purge(signal: AbortSignal): Promise<AnalyticsPurgeResult> {
    const result: AnalyticsPurgeResult = { deleted: 0, kept: 0 };
    const { profiles, unused } = await posthog.count();
    console.log(`[analytics-retention] ${unused} of ${profiles} profiles weren't used for ${RETENTION_MONTHS} months`);
    if (unused === 0) return result;
    if (unused > ALWAYS_FINE && unused > profiles * MAX_UNUSED_SHARE) {
      throw new Error(`Nothing deleted: ${unused} of ${profiles} unused profiles is more than a run should find`);
    }

    const since = new Date(now());
    since.setUTCMonth(since.getUTCMonth() - RETENTION_MONTHS);
    const due: string[] = [];
    for (const ids of await posthog.list(MAX_LISTED)) {
      if (signal.aborted || due.length === MAX_PER_RUN) break;
      if (await isStillUsed(ids, since)) result.kept += 1;
      else due.push(ids[0]!);
    }

    for (let from = 0; from < due.length && !signal.aborted; from += STEP) {
      const found = await posthog.delete(due.slice(from, from + STEP));
      if (found === 0) throw new Error("PostHog found none of the profiles it listed itself");
      result.deleted += found;
    }
    return result;
  };
}
