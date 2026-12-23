import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isBannedAccountDue, listBannedAccountsDue } from "@repo/supabase/queries/users/banned-accounts";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { createBannedAccountPurge } from "@/modules/accounts/banned-account-purge";
import { deleteAccount } from "@/modules/accounts/delete-account";

// Permanently banned accounts: deleted once their 90 days have passed. The
// rules live in modules/accounts/banned-account-purge.ts.

/** Nothing here is urgent to the hour: a ban comes due once, and a day late is fine. */
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

function createLiveBannedAccountsJob() {
  const { sweep } = createBannedAccountPurge({
    listDue: (limit) => listBannedAccountsDue(supabase, limit),
    isStillDue: (userId) => isBannedAccountDue(supabase, userId),
    // "admin": an admin decided the ban; delete_user_data's user.deleted event
    // has no separate reason for it.
    purge: (userId, stillDue) => deleteAccount(userId, { reason: "admin", revokeTwitch: true, stillDue }),
    report: reportError,
  });
  return createIntervalJob({
    name: "banned-accounts",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: sweep,
    onDone: (r) => {
      if (r.due > 0) {
        console.log(`[banned-account-purge] due ${r.due}, deleted ${r.deleted}, skipped ${r.skipped}, failed ${r.failed}`);
      }
    },
    errorContext: "banned-account-purge.sweep",
  });
}

/** Null (off) unless BANNED_ACCOUNT_DELETION_ENABLED is "true". */
export const bannedAccounts = env.BANNED_ACCOUNT_DELETION_ENABLED === "true" ? createLiveBannedAccountsJob() : null;
