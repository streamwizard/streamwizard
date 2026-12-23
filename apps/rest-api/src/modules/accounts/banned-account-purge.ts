import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";

/**
 * Permanent bans keep the account for 90 days, time for an appeal; after
 * that the account goes through the normal account deletion. What stays is
 * the banned_accounts row (Twitch id, Discord id, reason, date), which keeps
 * them from signing up again (GDPR review F29, Art. 5(1)(c) and 5(1)(e)).
 *
 * The database says who is due (banned_account_is_due): the 90 days have passed
 * and the ban still stands. It is asked again right before each deletion, so a
 * ban lifted in the meantime deletes nothing. jobs/banned-accounts.ts wires the
 * real services and says when it runs.
 *
 * An account with a Cloud OBS instance still up is skipped and reported, and
 * the next sweep tries again.
 *
 * Accounts banned on the same day all come due on the same day, so a sweep
 * tries at most MAX_PURGES_PER_SWEEP deletions and the next one carries on.
 */

/** Accounts deleted per pass, one after another: each one makes Twitch and R2 calls. */
export const MAX_PURGES_PER_SWEEP = 25;

/** More than one sweep deletes, so accounts that are skipped don't hold up the rest. */
const LIST_LIMIT = 500;

export interface BannedAccountPurgeDeps {
  listDue: (limit: number) => Promise<string[]>;
  isStillDue: (userId: string) => Promise<boolean>;
  /** Must ask `stillDue` right before the first step that can't be undone. */
  purge: (userId: string, stillDue: () => Promise<boolean>) => Promise<{ status: DeleteAccountStatus }>;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
}

export interface PurgeSweepResult {
  due: number;
  deleted: number;
  skipped: number;
  failed: number;
}

export function createBannedAccountPurge(deps: BannedAccountPurgeDeps) {
  /** One pass. A failed account is reported and retried on the next pass, never thrown. `signal` ends it between accounts. */
  async function sweep(signal?: AbortSignal): Promise<PurgeSweepResult> {
    const result: PurgeSweepResult = { due: 0, deleted: 0, skipped: 0, failed: 0 };
    let userIds: string[];
    try {
      userIds = await deps.listDue(LIST_LIMIT);
    } catch (error) {
      deps.report(error, "banned-account-purge.list");
      return result;
    }

    result.due = userIds.length;
    let attempts = 0;
    let runningObs = 0;
    for (const userId of userIds) {
      if (signal?.aborted || attempts >= MAX_PURGES_PER_SWEEP) break;
      // Counted before it runs: a deletion that fails halfway counts too.
      attempts++;
      try {
        const { status } = await deps.purge(userId, () => deps.isStillDue(userId));
        if (status === "deleted") result.deleted++;
        else {
          // Nothing was deleted, so it doesn't use up the sweep's limit.
          attempts--;
          // not_found: the account went another way (deleted by hand); the
          // auth delete already cleared the row's user_id.
          if (status !== "not_found") result.skipped++;
          if (status === "skipped_active_obs") runningObs++;
        }
      } catch (error) {
        result.failed++;
        deps.report(error, "banned-account-purge.delete", { userId });
      }
    }
    if (runningObs > 0) {
      deps.report(
        new Error("Banned accounts are due but still have a Cloud OBS instance; stop it so the next run can delete them"),
        "banned-account-purge.active-obs",
        { accounts: runningObs },
      );
    }
    return result;
  }

  return { sweep };
}
