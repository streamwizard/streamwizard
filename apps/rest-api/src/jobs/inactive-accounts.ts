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
import { createIntervalJob } from "@/lib/interval-job";
import { deleteAccount } from "@/modules/accounts/delete-account";
import { noticeMessaging } from "@/modules/accounts/deletion-notice";
import { inactivityWarningEmail } from "@/modules/accounts/inactivity-email";
import { createInactivitySweep } from "@/modules/accounts/inactivity-sweep";

// Inactive accounts: a warning email, then deletion 30 days later. The rules
// live in modules/accounts/inactivity-sweep.ts; this file wires the services.

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

function createLiveInactiveAccountsJob(messaging: MessagingConfig) {
  const { sweep } = createInactivitySweep({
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
  return createIntervalJob({
    name: "inactive-accounts",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: sweep,
    onDone: (r) => {
      if (r.warned || r.deleted || r.skipped || r.failed) {
        console.log(`[inactive-accounts] warned ${r.warned}, deleted ${r.deleted}, skipped ${r.skipped}, failed ${r.failed}`);
      }
    },
    errorContext: "inactive-accounts: sweep",
  });
}

const messaging = noticeMessaging(env);

/** Null (off) without PostHog's messaging settings: no warning email, so no deletion. */
export const inactiveAccounts = messaging ? createLiveInactiveAccountsJob(messaging) : null;
