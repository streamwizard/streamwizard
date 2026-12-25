import { Sentry } from "./sentry";
process.on("uncaughtException", (err) => {
  reportFatal(err, "workflow-engine");
});
process.on("unhandledRejection", (reason) => {
  Sentry.captureException(reason);
});

import { BUCKETS, initMetrics } from "@repo/metrics";
import { configureTracking, flushTracking } from "@repo/posthog/server";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { createApp } from "@/app";
import { env } from "@/lib/env";

// Workflow engine: BullMQ workers for workflow events, run steps and daily
// maintenance. Stateless between jobs, so more replicas means more throughput.

async function main() {
  initMetrics(BUCKETS.workflowEngine);
  configureTracking({
    app: "workflow-engine",
    onError: (error) => reportError(error, "workflow-engine: posthog"),
    isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
  });
  const app = createApp();
  await app.start();
  const server = Bun.serve({ port: env.PORT, fetch: app.fetch });
  console.log(`[workflow-engine] running on :${server.port}`);
  if (!env.DISCORD_BOT_TOKEN) console.warn("[workflow-engine] steps in streamers' Discord servers are off: needs DISCORD_BOT_TOKEN");

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log("[workflow-engine] shutting down");
    server.stop();
    await app.stop();
    await flushTracking();
    await flushSentry();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(async (error) => {
  Sentry.captureException(error);
  console.error("[workflow-engine] failed to start", error instanceof Error ? error.message : error);
  await flushSentry();
  process.exit(1);
});
