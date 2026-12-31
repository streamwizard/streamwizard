import { Sentry } from "./sentry";
process.on("uncaughtException", (err) => { reportFatal(err, "streamwizard-bot"); });
process.on("unhandledRejection", (reason) => { Sentry.captureException(reason); });
import { configureTracking, flushTracking } from "@repo/posthog/server";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { commit } from "@repo/sentry/commit";
import { supabase } from "@repo/supabase";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { describeError, toSafeError } from "@repo/sentry/safe-error";
import { flushChatCommands } from "./functions/trackChatCommand";
import { handlers } from "./handlers/eventHandler";
import type { EventSubLifecycleEvent } from "@repo/twitch-eventsub";
import { ConduitShardManager, parseShardIds } from "@repo/twitch-eventsub/shard-manager";
import { env } from "./lib/env";
import { createEventSubLogger, emitEventSubRow } from "./lib/eventsub-log";
import { createEventSubLogGroup } from "./lib/eventsub-log-group";
import { createEventSubTelemetry, createShardHeartbeat } from "./lib/eventsub-telemetry";
import { createShutdown } from "./lib/shutdown";
import { overlayWsClient } from "./overlay-ws-client";
import { createCommandChangesFeed } from "./modules/chat-commands/changes-feed";
import { commandUses } from "./modules/chat-commands/uses";
import { queueDesk } from "./modules/queue/queue";
import { timerChat } from "./modules/timers/chat-counter";
import { workflowIntake } from "./modules/workflows/live";
import { isMetricsEnabled, initMetrics, BUCKETS } from "@repo/metrics";
import { serviceAuthHeader } from "@repo/service-token";

initMetrics(BUCKETS.bot);

const production = "wss://eventsub.wss.twitch.tv/ws";
const websocketUrl = env.WS_SERVER_URL;

async function main() {
  try {
    const intake = workflowIntake;
    if (intake) handlers.setWorkflowSink((n) => intake.send(n));
    timerChat.start();
    commandUses.start();

    const commandChanges = websocketUrl ? createCommandChangesFeed(websocketUrl, () => serviceAuthHeader("consumer")) : null;
    if (websocketUrl) {
      overlayWsClient.connect(websocketUrl, () => serviceAuthHeader("bot"));
      commandChanges?.connect();
    }

    // One receiver per conduit shard. Each shard gets its own logger and
    // telemetry: both keep per-socket state (boot, migration in flight).
    // Metrics + Sentry trail, and a platform_events row per lifecycle event
    // for the Discord log channel. Alerting is the fleet engine's job.
    const shardIds = env.EVENTSUB_SHARD_IDS ? parseShardIds(env.EVENTSUB_SHARD_IDS) : undefined;
    // Several shards in one process hit a deploy or a network blip together;
    // their log rows are merged so the channel gets one row, not one per shard.
    const logGroup = (shardIds?.length ?? env.EVENTSUB_SHARD_COUNT) > 1 ? createEventSubLogGroup(emitEventSubRow) : null;
    const perShard = new Map<string, (event: EventSubLifecycleEvent) => void>();
    const onShardEvent = (shardId: string, event: EventSubLifecycleEvent) => {
      let handle = perShard.get(shardId);
      if (!handle) {
        const telemetry = createEventSubTelemetry(shardId);
        const log = createEventSubLogger(shardId, logGroup?.emit);
        handle = (e) => {
          telemetry(e);
          log(e);
        };
        perShard.set(shardId, handle);
      }
      handle(event);
    };

    const shards = new ConduitShardManager(handlers, {
      wsUrl: production,
      conduitId: env.TWITCH_CONDUIT_ID,
      shardCount: env.EVENTSUB_SHARD_COUNT,
      shardIds,
      onLifecycleEvent: onShardEvent,
      onHeartbeat: createShardHeartbeat(),
    });

    // Liveness probe (docker healthcheck). Shard state is not part of it:
    // the shards reconnect on their own, and a Twitch outage must not make
    // Swarm restart the bot in a loop. eventsub_shard metrics cover that.
    const healthServer = Bun.serve({
      port: env.PORT,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/health") {
          return Response.json({ ok: true, commit, shards: shards.getShardIds() });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    configureTracking({
      app: "streamwizard-bot",
      onError: (error) => reportError(error, "streamwizard-bot: posthog"),
      isOptedOut: (userId) => isAnalyticsOptedOut(supabase, userId),
    });

    const shutdown = createShutdown({
      stopEvents: () => {
        healthServer.stop();
        return shards.stop();
      },
      eventsSettled: () => handlers.settled(),
      finish: [
        () => queueDesk.flush(),
        () => overlayWsClient.disconnect(),
        () => commandChanges?.disconnect(),
        () => timerChat.flush(),
        () => workflowIntake?.close(),
        () => logGroup?.flush(),
        flushChatCommands,
        () => commandUses.flush(),
        flushTracking,
        () => flushSentry(),
        () => process.exit(0),
      ],
    });

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    console.log(`[metrics] ${isMetricsEnabled() ? "active — sending to " + env.INFLUXDB_URL : "disabled — set INFLUXDB_* env vars to enable"}`);
    console.log(`[eventsub] running shards ${shards.getShardIds().join(", ")} of ${env.EVENTSUB_SHARD_COUNT}`);
    await shards.start();
  } catch (error) {
    // Caught here, so the unhandledRejection hook above never sees it —
    // capture explicitly or a failed startup is invisible in Sentry.
    console.error(`[eventsub] failed to start receiver: ${describeError(error)}`);
    Sentry.captureException(toSafeError(error));
    await flushSentry();
    process.exit(1);
  }
}

main();
