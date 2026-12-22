import { Sentry } from "./sentry";
process.on("uncaughtException", (err) => { reportFatal(err, "discord-bot"); });
process.on("unhandledRejection", (reason) => { Sentry.captureException(reason); });

import { configureTracking, flushTracking } from "@repo/posthog/server";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { client } from "./lib/discord-client";
import { env } from "./lib/env";
import { loadCommands } from "./handlers/commandHandler";
import { loadEvents } from "./handlers/eventHandler";
import { shutdownTracker } from "@/lib/activity/activity-tracker";
import { stopAnnouncementScheduler } from "./lib/announcements/scheduler";
import { stopLogWorker } from "./lib/log-channel/worker";
import { stopTicketSweeper } from "@/lib/tickets/automation/sweeper";
import { startInternalServer } from "./http/server";

async function main() {
  configureTracking({
    app: "discord-bot",
    onError: (error) => reportError(error, "discord-bot: posthog"),
    isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
  });
  await loadCommands(client);
  await loadEvents(client);
  const stopInternalServer = startInternalServer(client);

  // Flush buffered activity counts and close open voice sessions before exit so
  // we don't lose in-flight data on deploys/restarts.
  const shutdown = async () => {
    stopInternalServer();
    await stopLogWorker();
    await stopTicketSweeper();
    await stopAnnouncementScheduler();
    await shutdownTracker();
    await client.destroy();
    await flushTracking();
    await flushSentry();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await client.login(env.DISCORD_BOT_TOKEN);
}

main().catch(async (error) => {
  // A rejection handled here never reaches the unhandledRejection hook above,
  // so capture it explicitly or a failed startup is invisible in Sentry.
  console.error("❌ Failed to start bot:", error);
  Sentry.captureException(error);
  await flushSentry();
  process.exit(1);
});
