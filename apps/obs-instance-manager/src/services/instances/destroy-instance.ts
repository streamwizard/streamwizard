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
import { removeLocalConfig, removeS3Config } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

// Permanent delete: tears down the container (if any), wipes the local config
// dir and the S3 prefix, then removes the DB row. Config cleanup is
// best-effort so a half-broken instance can still be deleted. The container is
// not: while it exists (Docker down or stuck) the row stays and this throws,
// because without a row nobody could stop it any more. Deleting again retries.
export async function destroyInstance(instance: Instance): Promise<void> {
  const id = instance.id;

  await withInstanceLock(id, async () => {
    const containerError = await destroyContainer(instance);

    // Also without a container: a failed start or a failed final push leaves
    // the dir behind. No push: the S3 prefix is removed right below.
    await removeLocalConfig(id).catch((e) =>
      log("error", "failed to remove local config dir of a deleted instance", {
        instanceId: id,
        error: (e as Error).message,
      })
    );

    await removeS3Config(instance.user_id, id).catch((e) =>
      log("warn", "S3 config removal failed", { instanceId: id, error: (e as Error).message })
    );

    if (containerError) throw containerError;

    // rest-api tells the owner it was deleted (the row is gone after this).
    await deleteInstance(id);
    forgetInstanceStorage(id);
  });
}

// Returns the error when the container may still exist, null once it is gone.
async function destroyContainer(instance: Instance): Promise<Error | null> {
  const id = instance.id;
  let containerId: string | null;
  try {
    // By name first: the row's container_id is null after an out-of-band
    // `docker restart` (the die handler clears it, nothing writes it back) and
    // out of date when this delete waited for a start.
    containerId = (await findContainerByName(instance.container_name))?.id ?? instance.container_id;
  } catch (e) {
    log("error", "failed to look up container of a deleted instance", { instanceId: id, error: (e as Error).message });
    return e as Error;
  }
  if (!containerId) return null;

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
      return new Error(`Container of instance ${id} is still there after the delete`, { cause: e });
    }
  } finally {
    clearApiStopping(containerId);
  }
  return null;
}
