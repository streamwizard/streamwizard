import { Sentry } from "./sentry";
process.on("uncaughtException", (err) => { reportFatal(err, "ws-server"); });
process.on("unhandledRejection", (reason) => { Sentry.captureException(reason); });
import { env } from "@/lib/env";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { isMetricsEnabled, initMetrics, BUCKETS } from "@repo/metrics";
import { fetch, websocket } from "@/app";
import { startKeepalive } from "@/modules/connections/keepalive";
import { startMonitorSnapshots } from "@/modules/monitor/jobs";
import { startRevokeSweep } from "@/modules/revoke/jobs";
import { startCluster } from "@/modules/cluster/relay";
import { redisBus } from "@/modules/cluster/redis-bus";
import { deliverBotBroadcast } from "@/modules/broadcast/route-broadcast";
import { revokeUser, sweepSceneCredentials, sweepSessionCredentials } from "@/modules/revoke/revoke";
import { ingestSessions } from "@/modules/ingest/sessions";
import { closeIngestNode } from "@/modules/revoke/routes";
import type { ConnectionData } from "@/types/connections";

initMetrics(BUCKETS.wsServer);

const server = Bun.serve<ConnectionData>({ port: env.PORT, fetch, websocket });

startKeepalive();
startMonitorSnapshots();
startRevokeSweep();
// Several replicas share bot messages and revokes over Redis; unset = one process.
if (env.REDIS_URL) {
  startCluster(redisBus(env.REDIS_URL), {
    broadcast: deliverBotBroadcast,
    revoke: revokeUser,
    revokeNode: closeIngestNode,
    endIngestSession: (sessionId) => ingestSessions.end(sessionId),
    // Revokes sent while this replica was unsubscribed are lost: re-check
    // every credential here and close only the ones no longer valid.
    resync: () => {
      void sweepSceneCredentials();
      void sweepSessionCredentials()
        .then((closed) => console.log(`[cluster] resubscribed: closed ${closed} revoked session socket(s)`))
        .catch((error) => reportError(error, "ws-server.cluster-resync"));
    },
  });
  console.log("[cluster] replicas linked over redis");
}

// Without a signal handler the container is killed outright on deploy and any
// queued Sentry event dies with it.
const shutdown = async () => {
  console.log("[ws-server] shutting down");
  server.stop();
  await flushSentry();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`[ws-server] listening on port ${server.port}`);
console.log(`[metrics] ${isMetricsEnabled() ? "active — sending to " + env.INFLUXDB_URL : "disabled — set INFLUXDB_* env vars to enable"}`);
