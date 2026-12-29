import { reportError, reportFatal } from "@repo/sentry";
import { websocket } from "hono/bun";
import app from "@/app";
import { registerShutdownHandlers } from "@/shutdown";
import { checkS3 } from "@/clients/s3";
import { reconcileContainers } from "@/services/docker/reconcile";
import { startEventListener } from "@/services/docker/event-listener";
import { startMissedDeathCheck } from "@/services/docker/missed-deaths";
import { startSceneListenerSync } from "@/services/obs/obs-event-listener";
import { startMetricsPersistence } from "@/services/metrics/metrics-persist";
import { loadCommandKeyHash, startCommandKeyRefresh } from "@/services/auth/command-key";
import { startConfigAutosave } from "@/services/storage/config-autosave";
import { startDiskCheck } from "@/services/storage/disk-check";
import { startOrphanSweep } from "@/services/instances/orphan-sweep";
import { startPlanSweep } from "@/services/instances/plan-sweep";
import { HTTP_IDLE_TIMEOUT_SECONDS, OBS_MEDIA_MAX_FILE_BYTES } from "@/utils/constants";
import { NODE_ID } from "@/utils/node";
import { log } from "@/utils/logger";

process.on("uncaughtException", (error) => reportFatal(error, "obs-instance-manager.uncaught-exception"));
process.on("unhandledRejection", (reason) => reportError(reason, "obs-instance-manager.unhandled-rejection"));

const port = Number(process.env.PORT) || 3000;

await checkS3();

// After a host reboot the rest-api is often not up yet when this runs. One
// failed attempt used to leave rows "running" for exited containers until the
// next manager restart, so retry. Retries stay before Bun.serve and the event
// listener: reconcile acts on one snapshot without instance locks, so it must
// not overlap a user's start/stop.
const RECONCILE_ATTEMPTS = 10;
const RECONCILE_RETRY_MS = 15_000;
for (let attempt = 1; attempt <= RECONCILE_ATTEMPTS; attempt++) {
  try {
    await reconcileContainers(NODE_ID);
    break;
  } catch (err) {
    const last = attempt === RECONCILE_ATTEMPTS;
    log("error", `boot-time container reconciliation failed${last ? ", giving up" : ", retrying"}`, {
      error: (err as Error).message,
      attempt,
    });
    if (!last) await Bun.sleep(RECONCILE_RETRY_MS);
  }
}

startEventListener();
startMissedDeathCheck();
startSceneListenerSync();
startMetricsPersistence(NODE_ID);

// Load this node's obs_command key hash so the /obs route can authenticate the
// obs-auto-switcher. The retry loop only fires while no hash is held (failed
// boot fetch); rotations propagate through verifyCommandKey's mismatch path,
// not polling.
await loadCommandKeyHash();
startCommandKeyRefresh();

startConfigAutosave();
startPlanSweep();
startDiskCheck();
startOrphanSweep();

const server = Bun.serve({
  port,
  fetch: app.fetch,
  websocket,
  // Calls that take longer opt out (middleware/no-idle-timeout.ts).
  idleTimeout: HTTP_IDLE_TIMEOUT_SECONDS,
  // Everything but media uploads is held to 10 MB by middleware/body-limit.ts.
  maxRequestBodySize: OBS_MEDIA_MAX_FILE_BYTES,
});

log("info", `OBS Panel API listening on port ${port}`);

registerShutdownHandlers(server);
