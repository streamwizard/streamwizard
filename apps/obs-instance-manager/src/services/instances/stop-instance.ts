import { clearApiStopping, markApiStopping, removeContainer, stopContainer } from "@/clients/docker";
import { getInstanceByIdAdmin, updateInstance } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import { apiRevokePluginToken } from "@/clients/streamwizard-api/plugin-token";
import { clearStreamKey, persistAndRemoveLocalConfig } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import { debug, log } from "@/utils/logger";
import type { Instance } from "@/types";

// Deliberate stop: stops the container, strips the stream key, pushes the
// config to S3, removes the container and marks the row "stopped".
//
// The row is read again under the lock: a stop that waited for a start must
// stop the container that start made, not the one the caller saw, and one that
// waited for another stop or a delete has nothing left to do.
//
// markApiStopping keeps the docker die-event handler (services/docker/event-listener.ts) from
// treating this as an out-of-band exit and doing its own status write/push.
export async function stopInstance(instance: Instance): Promise<Instance> {
  const id = instance.id;

  return withInstanceLock(id, async () => {
    const current = await getInstanceByIdAdmin(id);
    const containerId = current?.container_id;
    if (!containerId) return current ?? { ...instance, container_id: null, status: "stopped" };

    markApiStopping(containerId);
    // Leading-edge signal: this stop is deliberate. Lets other devices show
    // "Stopping…" instead of reading the imminent socket drop as a blip.
    broadcastLifecycle(id, "stopping");
    try {
      await stopContainer(containerId);

      await clearStreamKey(id).catch((e) =>
        log("warn", "failed to clear stream key before push", { instanceId: id, error: (e as Error).message })
      );

      await persistAndRemoveLocalConfig(instance.user_id, id);

      await removeContainer(containerId).catch((e) =>
        debug("docker", `remove failed for ${id}: ${(e as Error).message}`)
      );

      // The container is gone, so is the token's only holder. A failure only
      // leaves a token nobody has; the next start replaces it.
      await apiRevokePluginToken(id).catch((e: any) =>
        log("warn", "plugin token revoke failed", { instanceId: id, status: e?.response?.status ?? null })
      );

      const result = await updateInstance(id, { container_id: null, status: "stopped" });
      broadcastLifecycle(id, "stopped");
      return result;
    } finally {
      clearApiStopping(containerId);
    }
  });
}
