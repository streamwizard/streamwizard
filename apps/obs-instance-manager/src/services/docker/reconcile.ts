import { docker, getContainerStatus } from "@/clients/docker";
import { updateInstance } from "@/clients/streamwizard-api/instances";
import { postReconcileReport, type ReconcileInstanceResult } from "@/clients/streamwizard-api/nodes";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import { refreshNodeInstances } from "@/services/cache/instance-cache";
import { restartInstance } from "@/services/instances/instance-lifecycle";
import { trackInstanceEvent } from "@/services/metrics/influx-metrics";
import { RESTART_STAGGER_MS } from "@/utils/constants";
import { adoptOrRemoveContainer } from "@/services/docker/adopt";
import { getContainerExit, isNormalExit } from "@/services/docker/container-exit";
import { waitForGpuXserver } from "@/services/docker/gpu-xserver";
import { instanceIdFromContainerName, isInstanceContainer } from "@/utils/container-name";
import { debug, log } from "@/utils/logger";
import { peersFromEnv, reconcileInstanceNetworks } from "@/clients/instance-network";
import type { Instance } from "@/types";

// Boot-time reconciliation: cross-checks running OBS containers against
// the DB so a restarted API process doesn't operate on stale state (e.g.
// after a crash mid-create, or a container stopped/removed out-of-band).
// Instances the DB still expects to be running are auto-resumed (see
// restartInstance in instance-lifecycle.ts) rather than just marked stopped or
// error, so a node reboot or manager crash doesn't strand every paying
// customer's session until an operator notices. The exception is a container
// that exited with 0: OBS was closed from the inside.
export async function reconcileContainers(nodeId: string): Promise<void> {
  // The name filter is a substring match (it also hits this manager's own
  // obs-instance-manager container), so keep only real instance names.
  const dockerContainers = (
    await docker.listContainers({
      all: true,
      filters: { name: ["obs-instance-"] },
    })
  ).filter(isInstanceContainer);

  // Docker only, before the DB read: a rest-api outage at boot must not leave
  // running instances unreachable from a recreated manager container.
  const liveIds = new Set(
    dockerContainers.flatMap((c) => (c.Names ?? []).map(instanceIdFromContainerName)).filter((id): id is string => !!id)
  );
  await reconcileInstanceNetworks(docker, liveIds, peersFromEnv()).catch((err) =>
    log("warn", "instance network reconcile failed", { error: (err as Error).message })
  );

  // Live read (and boot-time cache warm-up): the process just started, so its
  // memory is empty by definition — reconcile must see the database's truth.
  const nodeInstances = await refreshNodeInstances();
  const knownContainerIds = new Set(
    nodeInstances.map((i) => i.container_id).filter((id): id is string => !!id)
  );

  const orphanedContainers: string[] = [];
  const adopted = new Set<string>();
  const instanceResults: ReconcileInstanceResult[] = [];
  let gpuXserverReady: Promise<void> | null = null;

  for (const container of dockerContainers) {
    if (!knownContainerIds.has(container.Id)) {
      // Restarted out-of-band while the manager was down: the row lost its container_id.
      const id = (container.Names ?? []).map(instanceIdFromContainerName).find((n) => n);
      const unlinked = nodeInstances.find((i) => i.id === id && !i.container_id);
      if (unlinked && container.State === "running") {
        const action = await adoptOrRemoveContainer(unlinked, container.Id, "reconcile");
        if (action === "adopted") {
          adopted.add(unlinked.id);
          instanceResults.push({ instance_id: unlinked.id, action: "marked_running" });
        }
        // The row itself is untouched when the container is removed (it stays stopped).
        if (action === "removed") instanceResults.push({ instance_id: unlinked.id, action: "no_change" });
        if (action !== "skipped") continue;
      }
      log("warn", "orphaned container with no matching DB record", {
        containerId: container.Id,
        names: container.Names,
      });
      orphanedContainers.push(container.Id);
    }
  }

  for (const instance of nodeInstances) {
    if (!instance.container_id) {
      // A create or start the manager died in (it runs before the server, so
      // none is in flight): no container came of it, so it can't stay "creating".
      if (instance.status === "creating" && !adopted.has(instance.id)) {
        await updateInstance(instance.id, { status: "error" });
        broadcastLifecycle(instance.id, "error");
        log("warn", "instance stuck creating without a container, marked error", { instanceId: instance.id });
        instanceResults.push({ instance_id: instance.id, action: "marked_error" });
      }
      continue;
    }

    const status = await getContainerStatus(instance.container_id);
    // Same as above, with a stale container_id: a start the manager died in
    // whose container isn't running (exited, or Docker can't say) ends in error.
    // not_found is handled with every other status below.
    if (instance.status === "creating" && (status === "stopped" || status === "unknown")) {
      await updateInstance(instance.id, { status: "error" });
      broadcastLifecycle(instance.id, "error");
      log("warn", "instance stuck creating with a container that isn't running, marked error", { instanceId: instance.id });
      instanceResults.push({ instance_id: instance.id, action: "marked_error" });
      continue;
    }
    if (status === "unknown") continue;

    try {
      const exit = status === "stopped" ? await getContainerExit(instance.container_id) : null;
      if (instance.status === "running" && status !== "running" && exit?.exitCode !== 0) {
        log("warn", "instance container not running but DB expects it to, attempting restart", {
          instanceId: instance.id,
          exitCode: exit?.exitCode,
        });
        if (exit && !isNormalExit(exit.exitCode)) {
          trackInstanceEvent(nodeId, instance.id, instance.user_id, "crash", {
            exitCode: exit.exitCode,
            reason: "reconcile",
          });
        }
        await (gpuXserverReady ??= waitForGpuXserver());
        instanceResults.push({ instance_id: instance.id, action: await resumeInstance(nodeId, instance) });
        await new Promise((resolve) => setTimeout(resolve, RESTART_STAGGER_MS));
      } else if (status === "not_found" && instance.status !== "error") {
        await updateInstance(instance.id, { status: "error" });
        broadcastLifecycle(instance.id, "error");
        log("warn", "instance container missing, marked error", { instanceId: instance.id });
        instanceResults.push({ instance_id: instance.id, action: "marked_error" });
        trackInstanceEvent(nodeId, instance.id, instance.user_id, "crash", { reason: "reconcile" });
      } else if (status === "running" && instance.status !== "running") {
        await updateInstance(instance.id, { status: "running" });
        broadcastLifecycle(instance.id, "started");
        log("info", "instance container running, resynced status", { instanceId: instance.id });
        instanceResults.push({ instance_id: instance.id, action: "marked_running" });
      } else if (status === "stopped" && instance.status === "running") {
        await updateInstance(instance.id, { status: "stopped" });
        broadcastLifecycle(instance.id, "stopped");
        log("info", "instance container stopped, resynced status", { instanceId: instance.id });
        instanceResults.push({ instance_id: instance.id, action: "marked_stopped" });
        trackInstanceEvent(nodeId, instance.id, instance.user_id, "stopped", { exitCode: 0, reason: "reconcile" });
      } else {
        instanceResults.push({ instance_id: instance.id, action: "no_change" });
      }
    } catch (e) {
      // One bad row (e.g. deleted meanwhile) must not fail the whole pass:
      // the boot retry in index.ts would then redo every instance.
      log("error", "reconcile failed for instance", { instanceId: instance.id, error: (e as Error).message });
    }
  }

  await reportReconcile(orphanedContainers, instanceResults);
}

async function resumeInstance(nodeId: string, instance: Instance): Promise<"restarted" | "restart_failed"> {
  try {
    await restartInstance(instance);
  } catch (e) {
    log("error", "instance auto-resume failed, marking error", {
      instanceId: instance.id,
      error: (e as Error).message,
    });
    trackInstanceEvent(nodeId, instance.id, instance.user_id, "restart_failed", { reason: "reconcile" });
    // A start refused before it began (no passwords, Twitch not connected)
    // leaves the row as it was, which is "running" here.
    await updateInstance(instance.id, { status: "error" });
    broadcastLifecycle(instance.id, "error");
    return "restart_failed";
  }
  log("info", "instance auto-resumed after reconcile", { instanceId: instance.id });
  trackInstanceEvent(nodeId, instance.id, instance.user_id, "auto_restarted", { reason: "reconcile" });
  return "restarted";
}

async function reportReconcile(
  orphanedContainers: string[],
  instances: ReconcileInstanceResult[]
): Promise<void> {
  if (!process.env.REST_API_URL) {
    debug("reconcile", "REST_API_URL not set, skipping reconcile report");
    return;
  }

  try {
    await postReconcileReport({
      reconciled_at: new Date().toISOString(),
      orphaned_containers: orphanedContainers,
      instances,
    });
  } catch {
    // error already logged by the response interceptor
  }
}
