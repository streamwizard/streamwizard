import { clearApiStopping, findContainerByName, markApiStopping, removeContainer, stopContainer } from "@/clients/docker";
import { forgetInstanceStorage } from "@/clients/s3";
import { deleteInstance } from "@/clients/streamwizard-api/instances";
import { removeLocalConfig, removeS3Config } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import { debug, log } from "@/utils/logger";
import type { Instance } from "@/types";

// Permanent delete: tears down the container (if any), wipes the local config
// dir and the S3 prefix, then removes the DB row. Container/config cleanup is
// best-effort so a half-broken instance can still be deleted.
export async function destroyInstance(instance: Instance): Promise<void> {
  const id = instance.id;

  await withInstanceLock(id, async () => {
    // container_id is null after an out-of-band `docker restart` (the die
    // handler clears it, nothing writes it back), so look the container up by name.
    const containerId =
      instance.container_id ?? (await findContainerByName(instance.container_name).catch(() => null))?.id;
    if (containerId) {
      markApiStopping(containerId);
      try {
        await stopContainer(containerId).catch((e) =>
          debug("docker", `stop failed for ${id}: ${(e as Error).message}`)
        );

        // No push: the S3 prefix is removed right below.
        await removeLocalConfig(id).catch((e) =>
          log("warn", "failed to remove local config dir before delete", {
            instanceId: id,
            error: (e as Error).message,
          })
        );

        await removeContainer(containerId).catch((e) =>
          debug("docker", `remove failed for ${id}: ${(e as Error).message}`)
        );
      } finally {
        clearApiStopping(containerId);
      }
    }

    await removeS3Config(instance.user_id, id).catch((e) =>
      log("warn", "S3 config removal failed", { instanceId: id, error: (e as Error).message })
    );

    // rest-api tells the owner it was deleted (the row is gone after this).
    await deleteInstance(id);
    forgetInstanceStorage(id);
  });
}
