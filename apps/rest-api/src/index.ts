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
import { jobStatuses, onlyWith, startJobs } from "@/lib/job-list";
import { createShutdown } from "@/lib/shutdown";
import { twitchDisconnects } from "@/modules/accounts/twitch-disconnects";
import { analyticsRetention } from "@/modules/analytics-retention/jobs";
import { appSubscriptions } from "@/modules/eventsub/app-subscriptions";
import { channelSubscriptions } from "@/modules/eventsub/channel-subscriptions";
import { pendingOnline, resumePendingOnline } from "@/modules/eventsub/resume-online";
import { liveStreamWatcher } from "@/modules/streams/live-stream-watcher";
import { twitchTokenValidator } from "@/jobs/twitch-token-validator";
import { livePostSweeper } from "@/modules/discord-live/post-sweeper";
import { liveRoleSweeper } from "@/modules/discord-live/role-sweeper";
import { discordAlertNames, discordAlertPosts, discordAlerts } from "@/modules/discord-servers/alerts/jobs";
import { discordClips, discordClipViews } from "@/modules/discord-servers/clips/jobs";
import { discordRecaps } from "@/modules/discord-servers/recap/job";
import { discordCleanUp } from "@/modules/discord-servers/cleanup/job";
import { discordRoleChecks, discordRoleGrants, discordServerLiveRoles, discordViewerChecks } from "@/modules/discord-servers/roles/jobs";
import { discordSchedule } from "@/modules/discord-servers/schedule/job";
import { discordStats } from "@/modules/discord-servers/stats/job";
import { backupPoller } from "@/modules/backups/poller";
import { assetReconciler } from "@/jobs/asset-reconciler";
import { bannedAccounts } from "@/jobs/banned-accounts";
import { inactiveAccounts } from "@/jobs/inactive-accounts";
import { planChanges } from "@/jobs/plan-changes";
import { obsStorageSweeper } from "@/modules/obs-nodes/storage-sweeper";
import { cmsScheduler } from "@/modules/cms/scheduler";
import { emptyCmsDrafts } from "@/modules/cms/empty-drafts";
import { contentStats } from "@/modules/cms/content-stats/live";
import { endedPreviewLinks } from "@/modules/cms/ended-preview-links";
import { replacedCmsFiles } from "@/modules/cms/replaced-files";
import { unfinishedCmsUploads } from "@/modules/cms/unfinished-uploads";
import { purgedTicketFiles } from "@/modules/discord-tickets/purged-files";
import { liveDiagnosticsRetention } from "@/modules/live-diagnostics/retention";
import { socialStatsSync } from "@/modules/social-stats/jobs";
import { workflowIntake } from "@/modules/workflows/intake";

initMetrics(BUCKETS.restApi);

const app = createApp(() => jobStatuses(jobs, env));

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

const R2_SETTINGS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ASSETS_BUCKET"] as const;

// Every job of this process. One in onlyWith() is off until its settings are
// there; the log and web-admin's API page say which those are.
const jobs = [
  // Its records live in memory only; picks up streams that were live across the restart.
  liveStreamWatcher,
  // Go-lives that the other process of a deploy got and never finished. Every minute.
  pendingOnline,
  // Twitch wants every user token validated on boot and hourly; the sweep also
  // keeps integrations_twitch.twitch_scopes current for the scope prompts.
  twitchTokenValidator,
  // The Discord live role is event-driven; this pass fixes what a restart or a
  // settings change in web-admin left behind.
  onlyWith(env.DISCORD_BOT_TOKEN && env.DISCORD_GUILD_ID ? liveRoleSweeper : null, "discord-live-role", ["DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID"]),
  // The go-live posts there that still say live after the stream.
  onlyWith(env.DISCORD_BOT_TOKEN && env.DISCORD_GUILD_ID ? livePostSweeper : null, "discord-live-posts", ["DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID"]),
  // Go-live alerts in the Discord servers of streamers: who is live, posts that
  // still have to be sent or ended, and the names in them once a day.
  onlyWith(discordAlerts, "discord-alerts", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordAlertPosts, "discord-alert-posts", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordAlertNames, "discord-alert-names", ["DISCORD_BOT_TOKEN"]),
  // Clips and stream recaps in the Discord servers of streamers.
  onlyWith(discordClips, "discord-clips", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordClipViews, "discord-clip-views", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordRecaps, "discord-recaps", ["DISCORD_BOT_TOKEN"]),
  // Roles in the Discord servers of streamers: who should have one, putting them
  // on and taking them off, and what is wrong with the ones they picked.
  onlyWith(discordServerLiveRoles, "discord-server-live-roles", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordViewerChecks, "discord-viewer-checks", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordRoleGrants, "discord-role-grants", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordRoleChecks, "discord-role-checks", ["DISCORD_BOT_TOKEN"]),
  // The Twitch schedule as events, and channels whose name shows a number, in
  // the Discord servers of streamers.
  onlyWith(discordSchedule, "discord-schedule", ["DISCORD_BOT_TOKEN"]),
  onlyWith(discordStats, "discord-stats", ["DISCORD_BOT_TOKEN"]),
  // Servers whose plan or access ended: the bot leaves after 14 days, and the
  // data goes 30 days after that. Daily.
  onlyWith(discordCleanUp, "discord-clean-up", ["DISCORD_BOT_TOKEN"]),
  // Proxmox backup monitoring.
  onlyWith(backupPoller, "backup-poller", ["PBS_URL", "PBS_NAMESPACE", "PBS_TOKEN_ID", "PBS_TOKEN_SECRET"]),
  // Blog and guides: scheduled posts go live, failed cache refreshes retry.
  // Always on; the cache refresh is skipped without NEXT_PUBLIC_BASE_URL + secret.
  cmsScheduler,
  // Media library hygiene: abandoned uploads and R2 objects with no row.
  onlyWith(assetReconciler, "asset-reconciler", R2_SETTINGS),
  // Blog and guide images whose upload was never finished.
  onlyWith(unfinishedCmsUploads, "cms-unfinished-uploads", R2_SETTINGS),
  // The old files of images that were replaced, 30 days later.
  onlyWith(replacedCmsFiles, "cms-replaced-files", R2_SETTINGS),
  // Image copies of Discord tickets whose conversation was purged after 12 months.
  onlyWith(purgedTicketFiles, "discord-ticket-files", R2_SETTINGS),
  // Diagnostics from the Live app: bundles older than 30 days and files without a row. Always on.
  liveDiagnosticsRetention,
  // Blog and guide preview links that ended a while ago. Always on.
  endedPreviewLinks,
  // Blog and guide drafts nobody put anything in, to the trash after a day. Always on.
  emptyCmsDrafts,
  // How posts are read, counted in PostHog once a day for web-admin.
  onlyWith(contentStats, "cms-content-stats", ["POSTHOG_PROJECT_ID", "POSTHOG_READ_API_KEY"]),
  // Plans that started, changed or ended, told to PostHog once each. Always on.
  planChanges,
  // Cloud OBS storage folders whose instance row is gone (an account deletion
  // while the node was down). Daily.
  onlyWith(obsStorageSweeper, "obs-storage-sweeper", ["OBS_STORAGE_SWEEP_ENABLED"]),
  // Permanently banned accounts: deleted 90 days after the ban was recorded,
  // keeping only the ban record (GDPR F29).
  onlyWith(bannedAccounts, "banned-accounts", ["BANNED_ACCOUNT_DELETION_ENABLED"]),
  // Accounts with no activity for 24 months: a warning email, then deletion
  // 30 days later. Needs the PostHog messaging settings too, so nobody goes
  // without a warning.
  onlyWith(inactiveAccounts, "inactive-accounts", [
    "INACTIVE_ACCOUNT_DELETION_ENABLED",
    "POSTHOG_PROJECT_ID",
    "POSTHOG_MESSAGING_API_KEY",
  ]),
  // Users who disconnected StreamWizard on Twitch: an email, then deletion 7
  // days later unless they sign in again.
  onlyWith(twitchDisconnects, "twitch-disconnects", ["POSTHOG_PROJECT_ID", "POSTHOG_MESSAGING_API_KEY"]),
  // Analytics profiles nobody used for 12 months, deleted in PostHog. Daily.
  onlyWith(analyticsRetention, "analytics-retention", ["POSTHOG_PROJECT_ID", "POSTHOG_DELETE_API_KEY"]),
  // The EventSub subscriptions about the app itself, such as the one that
  // reports those disconnects. Needs an HTTPS address.
  onlyWith(appSubscriptions, "app-subscriptions", ["STREAMWIZARD_API_URL"]),
  // The EventSub subscriptions of every channel: what is missing on Twitch is
  // created again. Every 6 hours.
  onlyWith(channelSubscriptions, "channel-subscriptions", ["STREAMWIZARD_API_URL", "TWITCH_CONDUIT_ID"]),
  // StreamWizard's own social channel stats, every 6 h.
  onlyWith(socialStatsSync, "social-stats", ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"]),
];
const runningJobs = startJobs(jobs, env);

// The streams that went live just before the restart, which Twitch didn't list
// yet. The watcher only picks up the ones already marked live.
backgroundWork.run("eventsub.resume-online", resumePendingOnline());
console.log(`[metrics] ${isMetricsEnabled() ? "active — sending to " + env.INFLUXDB_URL : "disabled — set INFLUXDB_* env vars to enable"}`);
const unsetNodeTokens = unsetNodeInfluxTokens();
if (unsetNodeTokens.length > 0) {
  console.warn(`[metrics] ${unsetNodeTokens.join(" and ")} not set: nodes claimed now get no metrics settings`);
}

// Without a signal handler the container is killed outright on deploy, and
// running work and queued Sentry events die with it.
const shutdown = createShutdown({
  stopServer: () => server.stop(),
  jobs: runningJobs,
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
