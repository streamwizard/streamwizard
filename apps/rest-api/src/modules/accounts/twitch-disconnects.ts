import { sendTransactionalEmail, type MessagingConfig } from "@repo/posthog/messaging";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { hasSignedInSince } from "@repo/supabase/queries/users/signed-in-since";
import {
  clearTwitchDisconnect,
  confirmTwitchDisconnectNotice,
  getSignInEmail,
  listTwitchDisconnects,
} from "@repo/supabase/queries/users/twitch-disconnects";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { deleteAccount } from "@/modules/accounts/delete-account";
import { noticeMessaging } from "@/modules/accounts/deletion-notice";
import { twitchDisconnectEmail } from "@/modules/accounts/twitch-disconnect-email";
import { createTwitchDisconnectSweep } from "@/modules/accounts/twitch-disconnect-sweep";
import { isStillDisconnected } from "@/modules/accounts/twitch-disconnected";

// Users who disconnected StreamWizard on Twitch: an email, then deletion 7 days
// later. The rules live in twitch-disconnect-sweep.ts; this file wires the
// services.

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

function createLiveTwitchDisconnectsJob(messaging: MessagingConfig) {
  const { sweep } = createTwitchDisconnectSweep({
    now: () => new Date(),
    list: (limit) => listTwitchDisconnects(supabase, limit),
    hasSignedInSince: (userId, since) => hasSignedInSince(supabase, userId, since),
    isStillDisconnected,
    clear: (disconnect) => clearTwitchDisconnect(supabase, disconnect),
    getEmail: (userId) => getSignInEmail(supabase, userId),
    sendNotice: (notice) => sendTransactionalEmail(messaging, twitchDisconnectEmail({ ...notice, webAppUrl: env.WEB_APP_URL })),
    confirmNotice: (disconnect, notifiedAt, deletionDueAt) =>
      confirmTwitchDisconnectNotice(supabase, disconnect, notifiedAt, deletionDueAt),
    deleteAccount: (userId, stillDue) => deleteAccount(userId, { reason: "twitch_revoked", revokeTwitch: false, stillDue }),
    report: reportError,
  });
  return createIntervalJob({
    name: "twitch-disconnects",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: sweep,
    onDone: (r) => {
      if (r.notified || r.kept || r.deleted || r.failed) {
        console.log(`[twitch-disconnects] notified ${r.notified}, kept ${r.kept}, deleted ${r.deleted}, failed ${r.failed}`);
      }
    },
    errorContext: "twitch-disconnects: sweep",
  });
}

const messaging = noticeMessaging(env);

/** Null (off) unless PostHog's messaging API is configured: nobody is deleted without being told first. */
export const twitchDisconnects = messaging ? createLiveTwitchDisconnectsJob(messaging) : null;
