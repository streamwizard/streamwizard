import { Sentry } from "./sentry";
process.on("uncaughtException", (err) => { reportFatal(err, "discord-bot"); });
process.on("unhandledRejection", (reason) => { Sentry.captureException(reason); });

import { closeMetrics } from "@repo/metrics";
import { configureTracking, flushTracking } from "@repo/posthog/server";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { client } from "./lib/discord-client";
import { env } from "./lib/env";
import { startGatewayMetrics } from "./lib/gateway-metrics";
import { loadCommands } from "./handlers/commandHandler";
import { loadEvents } from "./handlers/eventHandler";
import { startInternalServer } from "./http/server";
import { stopJobs } from "./shutdown";
import { stopWorkflows } from "./modules/workflows/jobs";

async function main() {
  // Not in lib/env, which the scripts read too: they work without it.
  if (env.NODE_ENV === "production" && !env.DISCORD_GUILD_ID) {
    throw new Error("DISCORD_GUILD_ID is not set. Without it the bot can't tell StreamWizard's own server from the others, so it doesn't start.");
  }
  configureTracking({
    app: "discord-bot",
    onError: (error) => reportError(error, "discord-bot: posthog"),
    isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
  });
  await loadCommands(client);
  await loadEvents(client);
  const stopInternalServer = startInternalServer(client);
  // From before the login, so a bot that can't get in shows too.
  const stopGatewayMetrics = startGatewayMetrics(client);

  // Flush buffered activity counts and close open voice sessions before exit so
  // we don't lose in-flight data on deploys/restarts.
  const shutdown = async () => {
    await stopJobs(stopInternalServer());
    stopGatewayMetrics();
    await client.destroy();
    // After that nothing new comes in, and what just happened still starts its workflows.
    await stopWorkflows();
    await Promise.all([flushTracking(), closeMetrics()]);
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
