// The one real GPU-bound Xorg, shared by every instance via VirtualGL (see
// docker-compose.yml). The container name is fixed (one compose stack = one
// machine = one GPU), so it can be matched by name.
export const GPU_XSERVER_CONTAINER_NAME = "gpu-xserver";

// How long after its container starts gpu-xserver is given before instances
// are started against it. entrypoint.sh's own Xorg-readiness wait (see
// ROLE=gpu-xserver) budgets up to ~20s, so this leaves some margin.
export const GPU_XSERVER_READY_MS = 25_000;
