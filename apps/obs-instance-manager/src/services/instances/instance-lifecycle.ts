// Shared "bring this instance's container up" flow, used by the end-user
// POST /:id/start route, the admin POST /instances/:id/start route, and
// boot-time/event-driven recovery (reconcileContainers, gpu-xserver restart
// handling in services/docker/) -- previously this logic was duplicated between
// instances.ts and admin.ts, which had already drifted (admin.ts's copy was
// missing the syncPlugins()/stream-key-injection steps the end-user route had).
import { findContainerByName } from "@/clients/docker";
import { updateInstance } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import type { InstanceSecrets } from "@/clients/streamwizard-api/secrets";
import { getInstanceSecrets } from "@/services/cache/instance-secrets-cache";
import { adoptRunningContainer, bringUpInstance, type StartSecrets } from "@/services/instances/bring-up";
import { requireStreamKey } from "@/services/instances/twitch";
import { hasPulledConfig } from "@/services/storage/obs-config";
import { withInstanceLock } from "@/utils/instance-lock";
import type { Instance } from "@/types";

export class InstanceLifecycleError extends Error {}

// Loads the instance's plaintext passwords from rest-api (which holds the
// encryption key). Any failure becomes an InstanceLifecycleError so the start
// is refused with a clear message, the same way a decrypt failure was before.
async function loadStartSecrets(instance: Instance): Promise<StartSecrets> {
  let secrets: InstanceSecrets;
  try {
    secrets = await getInstanceSecrets(instance.id);
  } catch (err) {
    throw new InstanceLifecycleError(
      `Could not load the instance's passwords from rest-api: ${(err as Error).message}`,
    );
  }
  if (!secrets.obs_ws_password) {
    throw new InstanceLifecycleError("Instance is missing OBS WebSocket password.");
  }
  return { ...secrets, obs_ws_password: secrets.obs_ws_password };
}

// Brings up (or resumes) an instance's container: pulls its config/plugins,
// resolves its secrets, creates and starts the Docker container, and syncs
// status back to the DB. On failure, marks the instance "error" and cleans
// up any orphaned container -- mirrors the try/catch shape both routes had.
//
// Locked per-instance (see withInstanceLock) so this never overlaps with
// another restartInstance call, nor with a concurrent stop/delete, for the
// same instance -- every caller (the start routes, reconcileContainers'
// auto-restart, and gpu-xserver recovery) funnels through here, so guarding
// here covers all of them without each call site needing its own lock.
export async function restartInstance(instance: Instance): Promise<Instance> {
  return withInstanceLock(instance.id, () => doRestartInstance(instance));
}

async function doRestartInstance(instance: Instance): Promise<Instance> {
  // Idempotency guard, checked before anything touches the config dir. The
  // row passed in may be stale (a start that queued on the lock behind another
  // start of the same instance), so Docker -- not the DB -- decides whether a
  // container already exists for this name.
  const existing = await findContainerByName(instance.container_name);
  // A running container the row doesn't know, on a dir no pull made, was started
  // outside the API after its config was removed: OBS runs blank in it. Adopting
  // it would save that blank config over the user's, so it is replaced instead
  // (same rule as services/docker/adopt.ts).
  if (existing?.running && (existing.id === instance.container_id || (await hasPulledConfig(instance.id)))) {
    return adoptRunningContainer(instance, existing.id);
  }

  // Preconditions that refuse the start outright come before the "starting"
  // broadcast and before anything touches S3 or the config dir: a refusal
  // here leaves the instance exactly as it was, so other devices must not be
  // told it's coming up (there'd be no terminal "error"/"stopped" to clear it).
  const secrets = await loadStartSecrets(instance);
  // Throws StreamKeyNotGrantedError when the user has not connected Twitch;
  // every caller (user start, admin start, auto-resume) already treats a
  // throw here as a failed start.
  const streamKey = await requireStreamKey(instance.user_id);

  // "creating" from here until running or error, so status readers (the
  // phone's GET /api/live/cloud-obs) see "starting" through the slow config
  // pull and boot. bringUpInstance ends every failure in "error", so none can
  // leave the row in "creating" (boot reconcile clears a crash's leftover).
  await updateInstance(instance.id, { status: "creating" });
  // Leading-edge signal: the box is coming up. Lets other devices show
  // "Starting…" during the provisioning/boot wait instead of nothing.
  broadcastLifecycle(instance.id, "starting");

  // Covers every start path funnelling through here: user start, admin start,
  // reconcile auto-resume, and gpu-xserver recovery.
  return bringUpInstance(instance, {
    streamKey,
    loadSecrets: async () => secrets,
    template: instance.config_template ?? undefined,
    staleContainer: existing,
  });
}
