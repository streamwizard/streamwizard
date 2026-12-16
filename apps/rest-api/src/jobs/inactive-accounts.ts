import { sendTransactionalEmail, type MessagingConfig } from "@repo/posthog/messaging";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  claimInactivityWarning,
  clearStaleInactivityWarnings,
  listInactiveAccounts,
  releaseInactivityWarning,
} from "@repo/supabase/queries/users/inactive-accounts";
import { env } from "@/env";
import { deleteAccount } from "@/modules/accounts/delete-account";
import { inactivityWarningEmail } from "@/modules/accounts/inactivity-email";
import { createInactivitySweep } from "@/modules/accounts/inactivity-sweep";

// Inactive accounts: a warning email, then deletion 30 days later. The rules
// live in modules/accounts/inactivity-sweep.ts; this file wires the services.

function createLiveInactiveAccountsJob(messaging: MessagingConfig) {
  return createInactivitySweep({
    now: () => new Date(),
    clearStaleWarnings: () => clearStaleInactivityWarnings(supabase),
    listInactive: (inactiveBefore, limit) => listInactiveAccounts(supabase, inactiveBefore, limit),
    claimWarning: (userId, warning) => claimInactivityWarning(supabase, userId, warning),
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
    deleteAccount: (userId) => deleteAccount(userId, { reason: "inactive", revokeTwitch: true }),
    report: reportError,
  });
}

/** Null (off) unless PostHog's messaging API is configured: no warning, no deletion. */
export const inactiveAccounts =
  env.POSTHOG_PROJECT_ID && env.POSTHOG_MESSAGING_API_KEY
    ? createLiveInactiveAccountsJob({
        host: env.POSTHOG_API_HOST,
        projectId: env.POSTHOG_PROJECT_ID,
        apiKey: env.POSTHOG_MESSAGING_API_KEY,
      })
    : null;
