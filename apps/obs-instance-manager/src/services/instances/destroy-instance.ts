import {
  clearApiStopping,
  findContainerByName,
  getContainerStatus,
  markApiStopping,
  removeContainer,
  stopContainer,
} from "@/clients/docker";
import { forgetInstanceStorage } from "@/clients/s3";
import { deleteInstance } from "@/clients/streamwizard-api/instances";
import { eraseLocalConfig, removeS3Config } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

// Permanent delete: tears down the container (if any), wipes the local config
// dir and the S3 prefix, then removes the DB row. While the container may still
// exist (Docker down or stuck) this throws before anything is erased and the
// row stays, because without a row nobody could stop it any more. Deleting
// again retries. The config cleanup after it is best-effort, so a half-broken
// instance can still be deleted.
export async function destroyInstance(instance: Instance): Promise<void> {
  const id = instance.id;

  await withInstanceLock(id, async () => {
    await destroyContainer(instance);

    // Also without a container: a failed start or a failed final push leaves
    // the dir behind. No push: the S3 prefix is removed right below.
    await eraseLocalConfig(id).catch((e) =>
      log("error", "failed to remove local config dir of a deleted instance", {
        instanceId: id,
        error: (e as Error).message,
      })
    );

    await removeS3Config(instance.user_id, id).catch((e) =>
      log("warn", "S3 config removal failed", { instanceId: id, error: (e as Error).message })
    );

    // rest-api tells the owner it was deleted (the row is gone after this).
    await deleteInstance(id);
    forgetInstanceStorage(id);
  });
}

// Throws when the container may still exist.
export async function destroyContainer(instance: Pick<Instance, "id" | "container_name" | "container_id">): Promise<void> {
  const id = instance.id;
  let containerId: string | null;
  try {
    // By name first: the row's container_id is null after an out-of-band
    // `docker restart` (the die handler clears it, nothing writes it back) and
    // out of date when this delete waited for a start.
    containerId = (await findContainerByName(instance.container_name))?.id ?? instance.container_id;
  } catch (e) {
    log("error", "failed to look up container of a deleted instance", { instanceId: id, error: (e as Error).message });
    throw e;
  }
  if (!containerId) return;

  markApiStopping(containerId);
  try {
    // removeContainer kills it when this fails, so that one decides.
    await stopContainer(containerId).catch((e) =>
      log("warn", "failed to stop container before delete", { instanceId: id, containerId, error: (e as Error).message })
    );
    await removeContainer(containerId);
  } catch (e) {
    if ((await getContainerStatus(containerId)) !== "not_found") {
      log("error", "failed to remove container of a deleted instance", {
        instanceId: id,
        containerId,
        error: (e as Error).message,
      });
      throw new Error(`Container of instance ${id} is still there after the delete`, { cause: e });
    }
  } finally {
    clearApiStopping(containerId);
  }
}
