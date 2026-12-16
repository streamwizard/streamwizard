import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { BANNED_ACCOUNT_RETENTION_DAYS, listBannedAccountsDueForPurge } from "@repo/supabase/queries/users/banned-accounts";
import { deleteAccount } from "@/modules/accounts/delete-account";

/**
 * Permanent bans keep the account for 90 days, time for an appeal; after
 * that the account goes through the normal account deletion. What stays is
 * the banned_accounts row (Twitch id, Discord id, reason, date), which keeps
 * them from signing up again (GDPR review F29, Art. 5(1)(c) and 5(1)(e)).
 *
 * Accounts banned on the same day all come due on the same day, so a sweep
 * takes a bounded batch and the next one carries on.
 */

/** Nothing here is urgent to the hour: a ban comes due once, and a day late is fine. */
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Let the process settle before the first pass. */
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

/** Accounts deleted per pass, one after another: each one makes Twitch and R2 calls. */
export const MAX_PURGES_PER_SWEEP = 25;

const DAY_MS = 24 * 60 * 60 * 1000;

type PurgeStatus = Awaited<ReturnType<typeof deleteAccount>>["status"];

export interface BannedAccountPurgeDeps {
  listDue: (bannedBefore: Date, limit: number) => Promise<string[]>;
  purge: (userId: string) => Promise<{ status: PurgeStatus }>;
  now?: () => number;
}

export interface PurgeSweepResult {
  due: number;
  deleted: number;
  skipped: number;
  failed: number;
}

export function createBannedAccountPurge(deps: BannedAccountPurgeDeps) {
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<PurgeSweepResult> | null = null;

  /** One pass. A failed account is reported and retried on the next pass, never thrown. */
  async function sweep(): Promise<PurgeSweepResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const result: PurgeSweepResult = { due: 0, deleted: 0, skipped: 0, failed: 0 };
      let userIds: string[];
      try {
        const bannedBefore = new Date(now() - BANNED_ACCOUNT_RETENTION_DAYS * DAY_MS);
        userIds = await deps.listDue(bannedBefore, MAX_PURGES_PER_SWEEP);
      } catch (error) {
        reportError(error, "banned-account-purge.list");
        return result;
      }

      result.due = userIds.length;
      for (const userId of userIds) {
        try {
          const { status } = await deps.purge(userId);
          // not_found: the account went another way (deleted by hand); the
          // auth delete already cleared the row's user_id.
          if (status === "skipped_active_obs") result.skipped++;
          else result.deleted++;
        } catch (error) {
          result.failed++;
          reportError(error, "banned-account-purge.delete", { userId });
        }
      }
      return result;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    const run = () =>
      sweep()
        .then((r) => {
          if (r.due > 0) {
            console.log(`[banned-account-purge] due ${r.due}, deleted ${r.deleted}, skipped ${r.skipped}, failed ${r.failed}`);
          }
          if (r.skipped > 0) {
            console.warn(`[banned-account-purge] ${r.skipped} banned account(s) still have a Cloud OBS instance up`);
          }
        })
        .catch((error) => reportError(error, "banned-account-purge.sweep"));
    setTimeout(run, FIRST_SWEEP_DELAY_MS).unref?.();
    timer = setInterval(run, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { sweep, start, stop };
}

export const bannedAccountPurge = createBannedAccountPurge({
  listDue: (bannedBefore, limit) => listBannedAccountsDueForPurge(supabase, bannedBefore, limit),
  // "admin": an admin decided the ban; delete_user_data's user.deleted event
  // has no separate reason for it.
  purge: (userId) => deleteAccount(userId, { reason: "admin", revokeTwitch: true }),
});
