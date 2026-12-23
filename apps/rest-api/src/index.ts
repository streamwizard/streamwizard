import { Sentry } from "@/sentry";
process.on("uncaughtException", (err) => { reportFatal(err, "rest-api"); });
process.on("unhandledRejection", (reason) => { Sentry.captureException(reason); });
import { env } from "@/env";
import { configureTracking, flushTracking } from "@repo/posthog/server";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { isMetricsEnabled, initMetrics, BUCKETS } from "@repo/metrics";
import { createApp } from "@/app";
import { backgroundWork } from "@/lib/background-work";
import { unsetNodeInfluxTokens } from "@/lib/node-influx";
import { kidsWithoutSigner } from "@/lib/node-token-jwks";
import { createShutdown } from "@/lib/shutdown";
import { twitchDisconnects } from "@/modules/accounts/twitch-disconnects";
import { appSubscriptions } from "@/modules/eventsub/app-subscriptions";
import { resumePendingOnline } from "@/modules/eventsub/resume-online";
import { viewerCountPoller } from "@/modules/streams/viewer-count-poller";
import { twitchTokenValidator } from "@/jobs/twitch-token-validator";
import { liveRoleSweeper } from "@/modules/discord-live/role-sweeper";
import { backupPoller } from "@/modules/backups/poller";
import { assetReconciler } from "@/jobs/asset-reconciler";
import { bannedAccounts } from "@/jobs/banned-accounts";
import { inactiveAccounts } from "@/jobs/inactive-accounts";
import { planChanges } from "@/jobs/plan-changes";
import { obsStorageSweeper } from "@/modules/obs-nodes/storage-sweeper";
import { cmsScheduler } from "@/jobs/cms-scheduler";
import { emptyCmsDrafts } from "@/modules/cms/empty-drafts";
import { contentStats } from "@/modules/cms/content-stats/live";
import { endedPreviewLinks } from "@/modules/cms/ended-preview-links";
import { replacedCmsFiles } from "@/modules/cms/replaced-files";
import { unfinishedCmsUploads } from "@/modules/cms/unfinished-uploads";
import { purgedTicketFiles } from "@/modules/discord-tickets/purged-files";
import { socialStatsSync } from "@/modules/social-stats/jobs";
import { workflowIntake } from "@/modules/workflows/intake";

initMetrics(BUCKETS.restApi);

const app = createApp();

const server = Bun.serve({
  fetch: app.fetch,
  hostname: "0.0.0.0",
  port: env.PORT,
});

configureTracking({
  app: "rest-api",
  onError: (error) => reportError(error, "rest-api: posthog"),
  isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
});

console.log(`[rest-api] listening on port ${env.PORT}`);

const unnamedKids = kidsWithoutSigner(env.NODE_TOKEN_PUBLIC_JWKS);
if (unnamedKids.length > 0) {
  console.warn(`[node-token] NODE_TOKEN_PUBLIC_JWKS keys without svc: ${unnamedKids.join(", ")}. See the @repo/node-token README`);
}

// Every job of this process. One that is null is off: its env isn't set.
const jobs = [
  // Pollers live in memory only; picks up streams that were live across the restart.
  viewerCountPoller,
  // Twitch wants every user token validated on boot and hourly; the sweep also
  // keeps integrations_twitch.twitch_scopes current for the scope prompts.
  twitchTokenValidator,
  // The Discord live role is event-driven; this pass fixes what a restart or a
  // settings change in web-admin left behind. No-op without the Discord env.
  liveRoleSweeper,
  // Proxmox backup monitoring. Needs the PBS env vars.
  backupPoller,
  // Blog and guides: scheduled posts go live, failed cache refreshes retry.
  // Always on; the cache refresh is skipped without CMS_SITE_URL + secret.
  cmsScheduler,
  // Media library hygiene: abandoned uploads and R2 objects with no row. Needs
  // the R2 env vars.
  assetReconciler,
  // Blog and guide images whose upload was never finished. Needs the R2 env vars.
  unfinishedCmsUploads,
  // The old files of images that were replaced, 30 days later. Needs the R2 env vars.
  replacedCmsFiles,
  // Image copies of Discord tickets whose conversation was purged after 12
  // months. Needs the R2 env vars.
  purgedTicketFiles,
  // Blog and guide preview links that ended a while ago. Always on.
  endedPreviewLinks,
  // Blog and guide drafts nobody put anything in, to the trash after a day. Always on.
  emptyCmsDrafts,
  // How posts are read, counted in PostHog once a day for web-admin. Needs the
  // project id and the key to read with.
  contentStats,
  // Plans that started, changed or ended, told to PostHog once each. Always on.
  planChanges,
  // Cloud OBS storage folders whose instance row is gone (an account deletion
  // while the node was down). Daily. Needs OBS_STORAGE_SWEEP_ENABLED.
  obsStorageSweeper,
  // Permanently banned accounts: deleted 90 days after the ban was recorded,
  // keeping only the ban record (GDPR F29). Needs BANNED_ACCOUNT_DELETION_ENABLED.
  bannedAccounts,
  // Accounts with no activity for 24 months: a warning email, then deletion
  // 30 days later. Needs INACTIVE_ACCOUNT_DELETION_ENABLED and the PostHog
  // messaging variables, so nobody goes without a warning.
  inactiveAccounts,
  // Users who disconnected StreamWizard on Twitch: an email, then deletion 7
  // days later unless they sign in again. Needs the PostHog messaging variables.
  twitchDisconnects,
  // The EventSub subscriptions about the app itself, such as the one that
  // reports those disconnects. Needs an HTTPS address.
  appSubscriptions,
  // StreamWizard's own social channel stats, every 6 h. Needs a platform's
  // credentials (YOUTUBE_* for now).
  socialStatsSync,
].filter((job) => job !== null);

for (const job of jobs) {
  job.start();
  console.log(`[${job.name}] active`);
}
// The streams that went live just before the restart, which Twitch didn't list
// yet. The viewer poller only picks up the ones already marked live.
backgroundWork.run("eventsub.resume-online", resumePendingOnline());
if (!contentStats) {
  console.log("[cms-content-stats] off: set POSTHOG_PROJECT_ID and POSTHOG_READ_API_KEY to count how posts are read");
}
if (!inactiveAccounts && env.INACTIVE_ACCOUNT_DELETION_ENABLED === "true") {
  console.warn("[inactive-accounts] off: set POSTHOG_PROJECT_ID and POSTHOG_MESSAGING_API_KEY to send the warnings");
}
if (!twitchDisconnects) {
  console.warn("[twitch-disconnects] off: set POSTHOG_PROJECT_ID and POSTHOG_MESSAGING_API_KEY; until then nobody is deleted after a Twitch disconnect");
}
console.log(`[metrics] ${isMetricsEnabled() ? "active — sending to " + env.INFLUXDB_URL : "disabled — set INFLUXDB_* env vars to enable"}`);
const unsetNodeTokens = unsetNodeInfluxTokens();
if (unsetNodeTokens.length > 0) {
  console.warn(`[metrics] ${unsetNodeTokens.join(" and ")} not set: nodes claimed now get no metrics settings`);
}

// Without a signal handler the container is killed outright on deploy, and
// running work and queued Sentry events die with it.
const shutdown = createShutdown({
  stopServer: () => server.stop(),
  jobs,
  background: backgroundWork,
  flushes: [
    // Together, so stopping stays within the time Docker gives it.
    () => Promise.all([flushTracking(), workflowIntake?.close()]).then(() => undefined),
    flushSentry,
  ],
  exit: process.exit,
});
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
