import { getInstanceByIdAdmin } from "@/clients/streamwizard-api/instances";
import { restartInstance } from "@/services/instances/instance-lifecycle";
import { trackInstanceEvent } from "@/services/metrics/influx-metrics";
import { dockerEventTime } from "@/services/docker/event-time";
import { GPU_XSERVER_CONTAINER_NAME, GPU_XSERVER_READY_MS } from "@/services/docker/gpu-xserver";
import { RESTART_STAGGER_MS } from "@/utils/constants";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

// If gpu-xserver restarts, every instance's render connection to it dies and
// OBS crashes inside each of them. An obs-instance-* container that dies this
// close to gpu-xserver has its crash attributed to the outage, and is queued
// for auto-resume once gpu-xserver is back, rather than left "error" for an
// operator to notice. Docker restarts gpu-xserver within about a second, so
// most instances die after it is already back: only the time decides.
const GPU_XSERVER_DIE_CORRELATION_WINDOW_MS = 15_000;

// An instance that can't be resumed (rest-api down, failed start) is tried
// again this often, up to this many times.
const RECOVERY_RETRY_MS = 30_000;
const RECOVERY_MAX_ATTEMPTS = 5;

type QueuedInstance = Pick<Instance, "id" | "node_id" | "user_id">;

let gpuXserverDiedAt: number | null = null;
// When gpu-xserver can be expected to serve instances again; null while it is down.
let gpuXserverUsableAt: number | null = null;
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
let recovering = false;
// Keyed by instance id. The row itself is looked up again at recovery, since
// its state may have moved on.
const pendingGpuRecovery = new Map<string, { instance: QueuedInstance; attempts: number }>();

// Called for an instance that crashed (status "error"), with the time its
// container died. If that is close to gpu-xserver's own death, the crash is
// almost certainly a side effect of losing the shared X/VirtualGL connection
// rather than something wrong with the instance itself: queue it for
// auto-resume. Returns whether it was attributed to the outage.
export function queueIfGpuCorrelated(instance: QueuedInstance, diedAt: number): boolean {
  // Either side: the two containers' exits can be recorded in any order.
  const correlated =
    gpuXserverDiedAt !== null && Math.abs(diedAt - gpuXserverDiedAt) <= GPU_XSERVER_DIE_CORRELATION_WINDOW_MS;
  if (!correlated) return false;

  pendingGpuRecovery.set(instance.id, { instance, attempts: 0 });
  log("info", "instance crash attributed to gpu-xserver outage, queued for auto-resume", {
    instanceId: instance.id,
  });
  scheduleRecovery();
  return true;
}

// Tracks gpu-xserver's own lifecycle (die/start) to correlate and auto-heal
// the instance crashes it causes.
export async function handleGpuXserverEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);

  const containerName: string = (event.Actor?.Attributes?.name ?? "").replace(/^\//, "");
  if (containerName !== GPU_XSERVER_CONTAINER_NAME) return;

  if (event.Action === "die") {
    gpuXserverDiedAt = dockerEventTime(event);
    gpuXserverUsableAt = null;
    clearRecoveryTimer();
    log("error", "gpu-xserver died, instance crashes around it will be attributed to it", {
      correlationWindowMs: GPU_XSERVER_DIE_CORRELATION_WINDOW_MS,
    });
    return;
  }

  if (event.Action !== "start") return;

  log("info", "gpu-xserver restarted, will attempt to resume affected instances after grace period", {
    graceMs: GPU_XSERVER_READY_MS,
    pending: pendingGpuRecovery.size,
  });
  gpuXserverUsableAt = dockerEventTime(event) + GPU_XSERVER_READY_MS;
  clearRecoveryTimer();
  scheduleRecovery();
}

function clearRecoveryTimer(): void {
  if (recoveryTimer) clearTimeout(recoveryTimer);
  recoveryTimer = null;
}

// One pass at a time: a running one schedules the next for whatever is left,
// and while gpu-xserver is down its start event does.
function scheduleRecovery(minDelayMs = 0): void {
  if (pendingGpuRecovery.size === 0 || gpuXserverUsableAt === null || recoveryTimer || recovering) return;
  recoveryTimer = setTimeout(
    () => {
      recoveryTimer = null;
      void recoverPendingInstances();
    },
    Math.max(gpuXserverUsableAt - Date.now(), minDelayMs)
  );
}

async function recoverPendingInstances(): Promise<void> {
  recovering = true;
  for (const instanceId of [...pendingGpuRecovery.keys()]) {
    // Went down again during this pass: resuming now would only crash.
    if (gpuXserverUsableAt === null || Date.now() < gpuXserverUsableAt) break;
    if (await recoverInstance(instanceId)) {
      await new Promise((resolve) => setTimeout(resolve, RESTART_STAGGER_MS));
    }
  }
  recovering = false;
  scheduleRecovery(RECOVERY_RETRY_MS);
}

// Returns whether a start was attempted. Never throws: a failed attempt puts
// the instance back in the queue.
async function recoverInstance(instanceId: string): Promise<boolean> {
  const queued = pendingGpuRecovery.get(instanceId);
  if (!queued) return false;
  pendingGpuRecovery.delete(instanceId);

  const { node_id: nodeId, user_id: userId } = queued.instance;
  try {
    const instance = await getInstanceByIdAdmin(instanceId);
    // Already handled some other way (started or stopped by hand, deleted)
    // since it was queued -- nothing to do.
    if (!instance || instance.status === "running" || instance.status === "stopped") return false;

    await restartInstance(instance);
    log("info", "instance auto-resumed after gpu-xserver recovery", { instanceId });
    trackInstanceEvent(nodeId, instanceId, userId, "auto_restarted", { reason: "gpu_xserver_recovery" });
  } catch (e) {
    const attempts = queued.attempts + 1;
    const error = (e as Error).message;
    if (attempts < RECOVERY_MAX_ATTEMPTS) {
      log("warn", "instance auto-resume after gpu-xserver recovery failed, will retry", { instanceId, attempts, error });
      // Unless it crashed and was queued again during this attempt.
      if (!pendingGpuRecovery.has(instanceId)) {
        pendingGpuRecovery.set(instanceId, { instance: queued.instance, attempts });
      }
    } else {
      log("error", "instance auto-resume after gpu-xserver recovery failed, giving up", { instanceId, attempts, error });
      trackInstanceEvent(nodeId, instanceId, userId, "restart_failed", { reason: "gpu_xserver_recovery" });
    }
  }
  return true;
}

/** Test-only: module state survives across tests in a file otherwise. */
export function resetGpuRecovery(): void {
  gpuXserverDiedAt = null;
  gpuXserverUsableAt = null;
  recovering = false;
  clearRecoveryTimer();
  pendingGpuRecovery.clear();
}
