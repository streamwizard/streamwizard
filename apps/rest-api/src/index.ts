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
import { kidsWithoutSigner } from "@/lib/node-token-jwks";
import { resumePendingOnline } from "@/modules/eventsub/resume-online";
import { viewerCountPoller } from "@/modules/streams/viewer-count-poller";
import { twitchTokenValidator } from "@/jobs/twitch-token-validator";
import { liveRoleSweeper } from "@/modules/discord-live/role-sweeper";
import { backupPoller } from "@/modules/backups/poller";
import { assetReconciler } from "@/jobs/asset-reconciler";
import { bannedAccounts } from "@/jobs/banned-accounts";
import { inactiveAccounts } from "@/jobs/inactive-accounts";
import { obsStorageSweeper } from "@/modules/obs-nodes/storage-sweeper";
import { cmsScheduler } from "@/jobs/cms-scheduler";
import { emptyCmsDrafts } from "@/modules/cms/empty-drafts";
import { contentStats } from "@/modules/cms/content-stats/live";
import { endedPreviewLinks } from "@/modules/cms/ended-preview-links";
import { replacedCmsFiles } from "@/modules/cms/replaced-files";
import { unfinishedCmsUploads } from "@/modules/cms/unfinished-uploads";
import { socialStatsSync } from "@/modules/social-stats/jobs";
import { workflowIntake } from "@/modules/workflows/intake";

initMetrics(BUCKETS.restApi);

const app = createApp();

const server = Bun.serve({
  fetch: app.fetch,
  hostname: "0.0.0.0",
  port: env.PORT,
});

// Without a signal handler the container is killed outright on deploy and any
// queued Sentry event dies with it.
configureTracking({
  app: "rest-api",
  onError: (error) => reportError(error, "rest-api: posthog"),
  isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
});

const shutdown = async () => {
  console.log("[rest-api] shutting down");
  server.stop();
  bannedAccounts?.stop();
  inactiveAccounts?.stop();
  await socialStatsSync?.stop();
  obsStorageSweeper?.stop();
  await unfinishedCmsUploads?.stop();
  await replacedCmsFiles?.stop();
  endedPreviewLinks.stop();
  emptyCmsDrafts.stop();
  contentStats?.stop();
  await workflowIntake?.close();
  await flushTracking();
  await flushSentry();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`[rest-api] listening on port ${env.PORT}`);

const unnamedKids = kidsWithoutSigner(env.NODE_TOKEN_PUBLIC_JWKS);
if (unnamedKids.length > 0) {
  console.warn(`[node-token] NODE_TOKEN_PUBLIC_JWKS keys without svc: ${unnamedKids.join(", ")}. See the @repo/node-token README`);
}

// Pollers live in memory only; pick up streams that were live across the restart.
void viewerCountPoller.resume();
// And the ones that went live just before it, which Twitch didn't list yet.
void resumePendingOnline();
// Twitch wants every user token validated on boot and hourly; the sweep also
// keeps integrations_twitch.twitch_scopes current for the scope prompts.
twitchTokenValidator.start();
// The Discord live role is event-driven; this pass fixes what a restart or a
// settings change in web-admin left behind. No-op without the Discord env.
liveRoleSweeper.start();
// Proxmox backup monitoring; null (off) unless the PBS env vars are set.
if (backupPoller) {
  backupPoller.start();
  console.log("[backup-poller] active");
}
// Blog and guides: scheduled posts go live, failed cache refreshes retry.
// Always on; the cache refresh is skipped without CMS_SITE_URL + secret.
cmsScheduler.start();
// Media library hygiene: abandoned uploads and R2 objects with no row. Null
// (off) unless the R2 env vars are set.
if (assetReconciler) {
  assetReconciler.start();
  console.log("[asset-reconciler] active");
}
// Blog and guide images whose upload was never finished. Null (off) unless the
// R2 env vars are set.
if (unfinishedCmsUploads) {
  unfinishedCmsUploads.start();
  console.log("[cms-unfinished-uploads] active");
}
// The old files of images that were replaced, 30 days later. Null (off) unless
// the R2 env vars are set.
if (replacedCmsFiles) {
  replacedCmsFiles.start();
  console.log("[cms-replaced-files] active");
}
// Blog and guide preview links that ended a while ago. Always on.
endedPreviewLinks.start();
// Blog and guide drafts nobody put anything in, to the trash after a day. Always on.
emptyCmsDrafts.start();
// How posts are read, counted in PostHog once a day for web-admin. Null (off)
// unless the project id and the key to read with are set.
if (contentStats) {
  contentStats.start();
  console.log("[cms-content-stats] active");
} else {
  console.log("[cms-content-stats] off: set POSTHOG_PROJECT_ID and POSTHOG_READ_API_KEY to count how posts are read");
}
// Cloud OBS storage folders whose instance row is gone (an account deletion
// while the node was down). Daily. Null (off) unless OBS_STORAGE_SWEEP_ENABLED.
if (obsStorageSweeper) {
  obsStorageSweeper.start();
  console.log("[obs-storage-sweeper] active");
}
// Permanently banned accounts: deleted 90 days after the ban was recorded,
// keeping only the ban record (GDPR F29). Null (off) unless
// BANNED_ACCOUNT_DELETION_ENABLED is "true".
if (bannedAccounts) {
  bannedAccounts.start();
  console.log("[banned-accounts] active");
}
// Accounts with no activity for 24 months: a warning email, then deletion
// 30 days later. Null (off) unless INACTIVE_ACCOUNT_DELETION_ENABLED is "true"
// and the PostHog messaging variables are set, so nobody goes without a warning.
if (inactiveAccounts) {
  inactiveAccounts.start();
  console.log("[inactive-accounts] active");
} else if (env.INACTIVE_ACCOUNT_DELETION_ENABLED === "true") {
  console.warn("[inactive-accounts] off: set POSTHOG_PROJECT_ID and POSTHOG_MESSAGING_API_KEY to send the warnings");
}
// StreamWizard's own social channel stats, every 6 h. Null (off) unless a
// platform's credentials are set (YOUTUBE_* for now).
if (socialStatsSync) {
  socialStatsSync.start();
  console.log("[social-stats] active");
}
console.log(`[metrics] ${isMetricsEnabled() ? "active — sending to " + env.INFLUXDB_URL : "disabled — set INFLUXDB_* env vars to enable"}`);
