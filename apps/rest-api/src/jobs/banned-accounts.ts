import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isBannedAccountDue, listBannedAccountsDue } from "@repo/supabase/queries/users/banned-accounts";
import { env } from "@/env";
import { createBannedAccountPurge } from "@/modules/accounts/banned-account-purge";
import { deleteAccount } from "@/modules/accounts/delete-account";

// Permanently banned accounts: deleted once their 90 days have passed. The
// rules live in modules/accounts/banned-account-purge.ts.
function createLiveBannedAccountsJob() {
  return createBannedAccountPurge({
    listDue: (limit) => listBannedAccountsDue(supabase, limit),
    isStillDue: (userId) => isBannedAccountDue(supabase, userId),
    // "admin": an admin decided the ban; delete_user_data's user.deleted event
    // has no separate reason for it.
    purge: (userId, stillDue) => deleteAccount(userId, { reason: "admin", revokeTwitch: true, stillDue }),
    report: reportError,
  });
}

/** Null (off) unless BANNED_ACCOUNT_DELETION_ENABLED is "true". */
export const bannedAccounts = env.BANNED_ACCOUNT_DELETION_ENABLED === "true" ? createLiveBannedAccountsJob() : null;
