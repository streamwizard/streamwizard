import { sendTransactionalEmail, type MessagingConfig } from "@repo/posthog/messaging";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  claimInactivityWarning,
  confirmInactivityWarning,
  clearStaleInactivityWarnings,
  isInactiveAccountDue,
  listInactiveAccounts,
  releaseInactivityWarning,
} from "@repo/supabase/queries/users/inactive-accounts";
import { env } from "@/env";
import { deleteAccount } from "@/modules/accounts/delete-account";
import { inactivityMessaging, inactivityWarningEmail } from "@/modules/accounts/inactivity-email";
import { createInactivitySweep } from "@/modules/accounts/inactivity-sweep";

// Inactive accounts: a warning email, then deletion 30 days later. The rules
// live in modules/accounts/inactivity-sweep.ts; this file wires the services.

function createLiveInactiveAccountsJob(messaging: MessagingConfig) {
  return createInactivitySweep({
    now: () => new Date(),
    clearStaleWarnings: () => clearStaleInactivityWarnings(supabase),
    listInactive: (inactiveBefore, limit) => listInactiveAccounts(supabase, inactiveBefore, limit),
    claimWarning: (userId) => claimInactivityWarning(supabase, userId),
    confirmWarning: (userId, deletionDueAt) => confirmInactivityWarning(supabase, userId, deletionDueAt),
    releaseWarning: (userId) => releaseInactivityWarning(supabase, userId),
    sendWarning: (account) => {
      const email = inactivityWarningEmail({
        userId: account.userId,
        to: account.email,
        lastActiveAt: account.lastActiveAt,
        deletionDueAt: account.deletionDueAt,
        webAppUrl: env.WEB_APP_URL,
      });
      return sendTransactionalEmail(messaging, email);
    },
    isStillDue: (userId, inactiveBefore) => isInactiveAccountDue(supabase, userId, inactiveBefore),
    deleteAccount: (userId, stillDue) => deleteAccount(userId, { reason: "inactive", revokeTwitch: true, stillDue }),
    report: reportError,
  });
}

const messaging = inactivityMessaging(env);

/** Null (off) unless INACTIVE_ACCOUNT_DELETION_ENABLED is "true" and PostHog's messaging API is configured. */
export const inactiveAccounts = messaging ? createLiveInactiveAccountsJob(messaging) : null;
