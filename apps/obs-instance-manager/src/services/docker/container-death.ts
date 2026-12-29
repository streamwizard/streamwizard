import { getContainerStatus, isApiStopping } from "@/clients/docker";
import { getInstanceByIdAdmin, updateInstanceByContainerId } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import { trackInstanceEvent } from "@/services/metrics/influx-metrics";
import { adoptOrRemoveContainer } from "@/services/docker/adopt";
import { isNormalExit, type ContainerExit } from "@/services/docker/container-exit";
import { queueIfGpuCorrelated } from "@/services/docker/gpu-recovery";
import { persistAndRemoveLocalConfig } from "@/services/storage/obs-config";
import { CONTAINER_RESTART_GRACE_MS } from "@/utils/constants";
import { withInstanceLock } from "@/utils/instance-lock";
import { debug, log } from "@/utils/logger";
import type { InstanceStatus } from "@/types";

// An instance container exited outside the API (crash, OOM, manual `docker
// stop`): syncs the row, tells the owner's devices, records the event, queues
// it for auto-resume when gpu-xserver caused it, and saves its config. Called
// from the live die event and from the periodic check for missed ones
// (missed-deaths.ts), so it can run twice for one death: the row is matched on
// container_id, which the first run clears.
export async function handleContainerDeath(containerId: string, { exitCode, diedAt }: ContainerExit): Promise<void> {
  if (isApiStopping(containerId)) {
    debug("docker", `skipping death handling for ${containerId}, an API route is already stopping it`);
    return;
  }

  const status: InstanceStatus = isNormalExit(exitCode) ? "stopped" : "error";

  const updated = await updateInstanceByContainerId(containerId, { status, container_id: null });
  if (!updated) return;

  // API-initiated stops are filtered out above via isApiStopping, so this only
  // fires for deaths the routes never see. updated is the only place user_id
  // is in scope.
  broadcastLifecycle(updated.id, status === "error" ? "error" : "stopped");

  // A crash around gpu-xserver's own death is queued for auto-resume (see
  // services/docker/gpu-recovery.ts).
  const gpuCorrelated = status === "error" && queueIfGpuCorrelated(updated, diedAt);

  // gpu-xserver's own death is the one error for the crashes it caused.
  const details = { instanceId: updated.id, containerId, exitCode, status };
  if (status === "error" && !gpuCorrelated) log("error", "instance crashed", details);
  else log("info", "instance container exited, synced status", details);

  trackInstanceEvent(updated.node_id, updated.id, updated.user_id, status === "error" ? "crash" : "stopped", {
    exitCode,
    reason: gpuCorrelated ? "gpu_xserver_outage" : undefined,
  });

  // Push config to S3 for containers that died out-of-band (not via the
  // /stop route, which handles this itself). If container_id was already
  // null the record wasn't found above, so this only runs for genuine
  // out-of-band exits. Locked so it can't interleave with an autosave or a
  // start; a start that ran first (auto-resume, user) already owns the dir
  // again, so skip if the instance has a container by the time we get in.
  // The grace period gives an out-of-band restart's start event time to re-link.
  await new Promise((resolve) => setTimeout(resolve, CONTAINER_RESTART_GRACE_MS));
  try {
    // Restarted out-of-band, but its start event came while the row still had
    // the container_id cleared above, so nothing re-linked it.
    if ((await getContainerStatus(containerId)) === "running") {
      await adoptOrRemoveContainer(updated, containerId, "restarted_after_exit");
    }
    await withInstanceLock(updated.id, async () => {
      const current = await getInstanceByIdAdmin(updated.id);
      // No row: deleted during the grace period, destroyInstance already cleaned up.
      if (!current || current.container_id) {
        debug("docker", `skipping config push after exit for ${updated.id}, it was restarted`);
        return;
      }
      await persistAndRemoveLocalConfig(updated.user_id, updated.id);
    });
  } catch (e) {
    log("warn", "obs config push failed after out-of-band container exit", {
      instanceId: updated.id,
      error: (e as Error).message,
    });
  }
}
