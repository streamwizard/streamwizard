// The one way an instance's container comes up, shared by a first create and
// every later start: load the passwords, pull the saved config and the
// plugins, create and start the container, and clean up when any of it fails.
// Callers hold the instance lock (withInstanceLock).
import { createContainer, findContainerByName, removeContainer, startContainer } from "@/clients/docker";
import { updateInstance } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import type { InstanceSecrets } from "@/clients/streamwizard-api/secrets";
import {
  clearStreamKey,
  hasPulledConfig,
  injectObsWsPassword,
  injectStreamKey,
  pullObsConfig,
  removeLocalConfig,
} from "@/services/storage/obs-config";
import { syncPlugins } from "@/services/storage/plugins";
import { issuePluginTokenOrNull } from "@/services/instances/plugin-token";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

// Its message is shown to the user; the cause is only logged.
export class SavedConfigUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Couldn't load your saved OBS settings. Try starting it again in a minute.", { cause });
  }
}

export type StartSecrets = InstanceSecrets & { obs_ws_password: string };

export interface BringUpOptions {
  streamKey: string | null;
  loadSecrets: () => Promise<StartSecrets>;
  // OBS template for the base layer; undefined means the default one.
  template: string | undefined;
  // A container that holds this instance's name but can't be adopted.
  staleContainer?: { id: string; running: boolean } | null;
}

// Marks the instance running against a container that already exists for it.
// Deliberately skips the config pull and password/stream-key injection: those
// write into the container's bind-mounted config dir, and rewriting it under a
// live OBS leaves the process on stale values (the obs-websocket password OBS
// loaded at boot no longer matches what the DB and dashboard hold).
export async function adoptRunningContainer(instance: Instance, containerId: string): Promise<Instance> {
  log("info", "container already running for instance, adopting instead of recreating", {
    instanceId: instance.id,
    containerId,
  });
  const updated = await updateInstance(instance.id, { container_id: containerId, status: "running" });
  broadcastLifecycle(instance.id, "started");
  return updated;
}

async function pullSavedConfig(instance: Instance, template: string | undefined): Promise<void> {
  try {
    await pullObsConfig(instance.user_id, instance.id, template);
  } catch (err) {
    log("error", "obs config pull failed, not starting the instance", {
      instanceId: instance.id,
      error: (err as Error).message,
    });
    throw new SavedConfigUnavailableError(err);
  }
}

// On failure the container is removed, the instance is marked "error" and the
// original error is rethrown -- unless a healthy container turns out to be
// running for it, which is adopted instead.
export async function bringUpInstance(instance: Instance, opts: BringUpOptions): Promise<Instance> {
  const instanceId = instance.id;
  let containerId: string | null = null;
  try {
    if (opts.staleContainer) {
      // Clear it so createContainer below doesn't fail on the name.
      log("warn", "removing stale container before start", { instanceId, containerId: opts.staleContainer.id });
      await removeContainer(opts.staleContainer.id);
      // Still running means it runs on the blank dir Docker made for it. The
      // pull below would push that over the saved config as a leftover.
      if (opts.staleContainer.running) await removeLocalConfig(instanceId);
    }

    const secrets = await opts.loadSecrets();
    await Promise.all([
      pullSavedConfig(instance, opts.template),
      syncPlugins().catch((e) =>
        log("warn", "plugin sync failed, starting with existing local plugins", {
          instanceId,
          error: (e as Error).message,
        })
      ),
    ]);

    await injectObsWsPassword(instanceId, secrets.obs_ws_password);
    if (opts.streamKey) await injectStreamKey(instanceId, opts.streamKey);

    // A new container gets a new token, which kills the old one. Only here, on
    // the create path: an adopted running container keeps the token it has.
    const pluginToken = await issuePluginTokenOrNull(instanceId);

    containerId = await createContainer({
      instanceId,
      containerName: instance.container_name,
      resolution: instance.resolution,
      obsWsPassword: secrets.obs_ws_password,
      viewerPassword: secrets.vnc_password,
      pluginToken,
      memory_mb: instance.memory_mb,
      cpu_quota: instance.cpu_quota,
      shm_size: instance.shm_size,
    });
    await startContainer(containerId);
    const updated = await updateInstance(instanceId, { container_id: containerId, status: "running" });
    broadcastLifecycle(instanceId, "started");
    return updated;
  } catch (err) {
    log("error", "instance start failed", { instanceId, error: (err as Error).message });
    // The container goes first: it holds the stream key and a GPU session, and
    // the status update below may fail for the same reason the start did.
    if (containerId) {
      await removeContainer(containerId).catch((e) =>
        log("error", "container of a failed start could not be removed", {
          instanceId,
          containerId,
          error: (e as Error).message,
        })
      );
    }

    // Never mark a live instance "error": if a container for this instance
    // is running (ours was just removed above, so this is a different one
    // that appeared alongside this attempt), the instance is healthy --
    // report that instead of the failed create.
    const survivor = await findContainerByName(instance.container_name).catch(() => null);
    if (survivor?.running && (await hasPulledConfig(instanceId))) {
      log("warn", "start failed but a running container exists for instance, adopting it", {
        instanceId,
        containerId: survivor.id,
        error: (err as Error).message,
      });
      return adoptRunningContainer(instance, survivor.id);
    }

    // The config dir stays for the next start (it may hold unsynced changes);
    // the key doesn't have to.
    await clearStreamKey(instanceId).catch((e) =>
      log("warn", "failed to clear stream key after a failed start", { instanceId, error: (e as Error).message })
    );
    await updateInstance(instanceId, { status: "error" }).catch((e) =>
      log("error", "failed start could not be saved to the instance row", { instanceId, error: (e as Error).message })
    );
    broadcastLifecycle(instanceId, "error");
    throw err;
  }
}
