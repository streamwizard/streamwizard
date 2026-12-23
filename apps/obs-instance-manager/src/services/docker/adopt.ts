import { clearApiStopping, getContainerStatus, markApiStopping, removeContainer, stopContainer } from "@/clients/docker";
import { getInstanceByIdAdmin, updateInstance } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import { hasPulledConfig, setAsideUnpulledConfig } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

export type AdoptResult = "adopted" | "removed" | "skipped";

// A container for this instance runs while the row says it has none (an
// out-of-band `docker restart`). Re-link it while its bind-mounted config is
// still on disk; once the die handler removed the dir, Docker recreated it
// empty and OBS runs on a blank config, so remove that container and set the
// blank dir aside (the config is in S3). When this is cut off in between, the
// next start or stop sets it aside: such a dir is never pushed.
export function adoptOrRemoveContainer(instance: Instance, containerId: string, reason: string): Promise<AdoptResult> {
  return withInstanceLock(instance.id, async () => {
    const current = await getInstanceByIdAdmin(instance.id);
    if (!current || current.container_id) return "skipped";

    // A start that held the lock until now may have failed and removed it again.
    if ((await getContainerStatus(containerId)) !== "running") return "skipped";

    // Neither Docker's recreated bind dir nor a blank OBS came from a pull.
    if (await hasPulledConfig(instance.id)) {
      await updateInstance(instance.id, { container_id: containerId, status: "running" });
      broadcastLifecycle(instance.id, "started");
      log("info", "re-linked instance container started outside the API", { instanceId: instance.id, containerId, reason });
      return "adopted";
    }

    markApiStopping(containerId);
    try {
      await stopContainer(containerId).catch(() => {});
      await removeContainer(containerId);
    } finally {
      clearApiStopping(containerId);
    }
    await setAsideUnpulledConfig(instance.id);
    log("warn", "removed instance container started on an empty config dir", { instanceId: instance.id, containerId, reason });
    return "removed";
  });
}
