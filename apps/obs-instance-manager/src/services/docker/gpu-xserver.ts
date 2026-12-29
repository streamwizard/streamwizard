import { docker } from "@/clients/docker";
import { log } from "@/utils/logger";

// The one real GPU-bound Xorg, shared by every instance via VirtualGL (see
// docker-compose.yml). The container name is fixed (one compose stack = one
// machine = one GPU), so it can be matched by name.
export const GPU_XSERVER_CONTAINER_NAME = "gpu-xserver";

// How long after its container starts gpu-xserver is given before instances
// are started against it. entrypoint.sh's own Xorg-readiness wait (see
// ROLE=gpu-xserver) budgets up to ~20s, so this leaves some margin.
export const GPU_XSERVER_READY_MS = 25_000;

// After a node reboot Docker starts gpu-xserver and this manager together, and
// an instance started before it is ready exits right away. Returns at once when
// it has been up long enough, or when the node has none (OBS_GPU_MODE=direct).
export async function waitForGpuXserver(): Promise<void> {
  let waitMs: number;
  try {
    const { State } = await docker.getContainer(GPU_XSERVER_CONTAINER_NAME).inspect();
    waitMs = State.Running ? Date.parse(State.StartedAt) + GPU_XSERVER_READY_MS - Date.now() : GPU_XSERVER_READY_MS;
  } catch (err: any) {
    if (err?.statusCode !== 404) log("error", "gpu-xserver inspect failed", { error: err?.message ?? String(err) });
    return;
  }
  if (waitMs <= 0) return;
  log("info", "waiting for gpu-xserver before resuming instances", { waitMs });
  await new Promise((resolve) => setTimeout(resolve, waitMs));
}
