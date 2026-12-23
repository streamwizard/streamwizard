import { docker, isApiStopping } from "@/clients/docker";
import { getInstanceByIdAdmin, updateInstanceByContainerId } from "@/clients/streamwizard-api/instances";
import { broadcastLifecycle } from "@/clients/streamwizard-api/events";
import { trackInstanceEvent } from "@/services/metrics/influx-metrics";
import { attachInstance, detachInstance } from "@/services/obs/obs-event-listener";
import { persistAndRemoveLocalConfig } from "@/services/storage/obs-config";
import { handleGpuXserverEvent, queueIfGpuCorrelated } from "@/services/docker/gpu-recovery";
import { dockerEventTime } from "@/services/docker/event-time";
import { adoptOrRemoveContainer } from "@/services/docker/adopt";
import { CONTAINER_RESTART_GRACE_MS } from "@/utils/constants";
import { withInstanceLock } from "@/utils/instance-lock";
import { debug, log } from "@/utils/logger";
import type { InstanceStatus } from "@/types";
import { instanceIdFromContainerName } from "@/utils/container-name";
import { isPeer, peersFromEnv, rejoinInstanceNetworks } from "@/clients/instance-network";

const EVENT_RECONNECT_DELAY_MS = 5000;

// Live counterpart to reconcileContainers: subscribes to Docker's event
// stream so a container that dies between reconciliation runs (crash, OOM
// kill, manual `docker stop` outside the API) updates the DB immediately
// instead of waiting for the next restart. Also watches gpu-xserver's own
// die/start events to auto-resume instances that crashed because of it (see
// services/docker/gpu-recovery.ts). Reconnects on stream errors/EOF since a
// dropped connection would otherwise silently stop all live updates.
export function startEventListener(): void {
  docker.getEvents(
    { filters: JSON.stringify({ type: ["container"], event: ["die", "start"] }) },
    (err, stream) => {
      if (err || !stream) {
        log("error", "failed to attach docker event listener, retrying", {
          error: err?.message,
          retryMs: EVENT_RECONNECT_DELAY_MS,
        });
        setTimeout(startEventListener, EVENT_RECONNECT_DELAY_MS);
        return;
      }

      log("info", "docker event listener attached");

      stream.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          handleGpuXserverEvent(line).catch((e) =>
            debug("docker", `failed to handle gpu-xserver event: ${e?.message ?? e}`)
          );
          handleContainerDieEvent(line).catch((e) =>
            debug("docker", `failed to handle container die event: ${e?.message ?? e}`)
          );
          handleContainerStartEvent(line).catch((e) =>
            debug("docker", `failed to handle container start event: ${e?.message ?? e}`)
          );
          handleObsSceneWatchEvent(line).catch((e) =>
            debug("docker", `failed to handle obs scene watch event: ${e?.message ?? e}`)
          );
          handlePeerStartEvent(line).catch((e) =>
            log("warn", "instance networks not rejoined after peer start", { error: e?.message ?? String(e) })
          );
        }
      });

      stream.on("error", (streamErr: Error) => {
        log("warn", "docker event stream errored, reconnecting", {
          error: streamErr.message,
          retryMs: EVENT_RECONNECT_DELAY_MS,
        });
        setTimeout(startEventListener, EVENT_RECONNECT_DELAY_MS);
      });

      stream.on("end", () => {
        log("warn", "docker event stream ended, reconnecting", { retryMs: EVENT_RECONNECT_DELAY_MS });
        setTimeout(startEventListener, EVENT_RECONNECT_DELAY_MS);
      });
    }
  );
}

// Attaches/detaches the scene listener (services/obs/obs-event-listener.ts) as
// instance containers come and go. Deliberately its own handler rather than a
// branch inside handleContainerDieEvent: that one early-returns for containers
// marked via markApiStopping, so a detach placed there would leak a live socket
// on every ordinary /stop and /delete. Detaching is safe whoever initiated it.
async function handleObsSceneWatchEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start" && event.Action !== "die") return;

  // Container names are `obs-instance-${instanceId}`, so a detach needs no DB
  // round trip. Anything else (this manager's own container included) is ignored.
  const instanceId = instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "");
  if (!instanceId) return;

  if (event.Action === "die") {
    detachInstance(instanceId);
    return;
  }

  // "start" fires well before OBS is listening (entrypoint.sh waits on Xorg
  // first); the listener's own backoff absorbs that.
  const instance = await getInstanceByIdAdmin(instanceId);
  if (!instance) return;
  attachInstance(instance);
}

// A recreated manager or shared container (rest-api, ingest) is on none of the
// per-instance networks any more: join it to all of them again.
export async function handlePeerStartEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start" || !event.Actor?.ID) return;
  const peers = peersFromEnv();
  if (!isPeer(peers, { Id: event.Actor.ID, Names: [event.Actor.Attributes?.name ?? ""] })) return;
  await rejoinInstanceNetworks(docker, peers);
}

// A start the API did not do (row has no container_id): an out-of-band
// `docker restart`. API starts write container_id first, so they are left alone.
export async function handleContainerStartEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start") return;

  const instanceId = instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "");
  const containerId: string | undefined = event.Actor?.ID;
  if (!instanceId || !containerId || isApiStopping(containerId)) return;

  const instance = await getInstanceByIdAdmin(instanceId);
  if (!instance || instance.container_id) return;
  await adoptOrRemoveContainer(instance, containerId, "start_event");
}

export async function handleContainerDieEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  // The event stream also carries "start" events (for gpu-xserver
  // recovery, see handleGpuXserverEvent/startEventListener) -- this handler
  // only cares about "die".
  if (event.Action !== "die") return;

  if (!instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "")) return;

  const containerId: string | undefined = event.Actor?.ID;
  if (!containerId) return;

  if (isApiStopping(containerId)) {
    debug("docker", `skipping die-event handling for ${containerId}, an API route is already stopping it`);
    return;
  }

  const exitCode = Number(event.Actor?.Attributes?.exitCode ?? -1);
  // 0 = clean exit, 143 = SIGTERM (docker stop), both are normal stops.
  const status: InstanceStatus = exitCode === 0 || exitCode === 143 ? "stopped" : "error";

  const updated = await updateInstanceByContainerId(containerId, { status, container_id: null });
  if (!updated) return;

  // Out-of-band exit (crash, OOM, manual `docker stop`) -- API-initiated stops
  // are filtered out above via isApiStopping, so this only fires for
  // deaths the routes never see. updated is the only place user_id is in scope.
  broadcastLifecycle(updated.id, status === "error" ? "error" : "stopped");

  log("info", "instance container exited, synced status", {
    instanceId: updated.id,
    containerId,
    exitCode,
    status,
  });

  // A crash right after gpu-xserver went down is queued for auto-resume (see
  // services/docker/gpu-recovery.ts).
  const gpuCorrelated = status === "error" && queueIfGpuCorrelated(updated, dockerEventTime(event));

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
  await withInstanceLock(updated.id, async () => {
    const current = await getInstanceByIdAdmin(updated.id);
    // No row: deleted during the grace period, destroyInstance already cleaned up.
    if (!current || current.container_id) {
      debug("docker", `skipping config push after exit for ${updated.id}, it was restarted`);
      return;
    }
    await persistAndRemoveLocalConfig(updated.user_id, updated.id);
  }).catch((e) =>
    log("warn", "obs config push failed after out-of-band container exit", {
      instanceId: updated.id,
      error: (e as Error).message,
    })
  );
}
