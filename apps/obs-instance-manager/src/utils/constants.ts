// Shared between the user-facing /metrics/stream SSE endpoint and the
// admin /metrics/stream websocket so both poll cAdvisor/nvidia-smi on the
// same cadence.
export const STREAM_INTERVAL_MS = 3000;

export const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;

// Media uploads bypass MAX_REQUEST_BODY_BYTES (see middleware/body-limit.ts) -- real assets
// (video/audio) routinely exceed 10MB. These bound them instead: a per-file
// ceiling and a per-instance storage quota fallback used only when the
// instance row has no storage_quota_mb (should not happen post-migration).
export const OBS_MEDIA_MAX_FILE_BYTES = Number(process.env.OBS_MEDIA_MAX_FILE_BYTES) || 2 * 1024 * 1024 * 1024; // 2GB
export const OBS_MEDIA_QUOTA_MB_FALLBACK = Number(process.env.OBS_MEDIA_QUOTA_MB) || 500;

// Room for an instance's settings folder (OBS, browser storage) on top of its
// media quota, and the free space the node keeps for everyone
// (services/storage/disk-check.ts). Free space is looked at every pass; the
// folders are only measured when it runs short, and every few minutes to log
// what is over its limit.
export const OBS_SETTINGS_LIMIT_MB = Number(process.env.OBS_SETTINGS_LIMIT_MB) || 2048;
export const DISK_RESERVE_MB = Number(process.env.OBS_DISK_RESERVE_MB) || 10 * 1024;
export const DISK_CHECK_INTERVAL_MS = 15 * 1000;
export const DISK_MEASURE_INTERVAL_MS = 5 * 60 * 1000;

// An upload whose next bytes take longer than this is dropped.
export const MEDIA_UPLOAD_STALL_MS = 60 * 1000;

// Storage (clients/s3-timeouts.ts). Idle: nothing moved for this long, in either
// direction. It has to outlast a copy of a large file inside storage, and the
// last bytes of an upload, which the system may still be sending.
export const S3_CONNECT_TIMEOUT_MS = 10 * 1000;
export const S3_IDLE_TIMEOUT_MS = 60 * 1000;

// Bun.serve limits (index.ts). Idle: a connection with no traffic for this many
// seconds is closed, also while the route works on the answer, so it must
// outlast a slow rest-api call (15 s). Bun's defaults are 10 s and 128 MB.
export const HTTP_IDLE_TIMEOUT_SECONDS = 30;

// S3 config push only otherwise happens on a clean /stop, /delete, or a
// die event -- a hard crash of the manager process or the host itself loses
// any config changes since the last one of those. This periodic push bounds
// that loss window for running instances.
export const CONFIG_AUTOSAVE_INTERVAL_MS = 5 * 60 * 1000;

// How often the node stops running instances whose owner lost their Cloud OBS
// plan (services/plan-sweep.ts). web-admin stops them right away on a revoke;
// this catches a grant that simply expires, and any stop that didn't land.
export const PLAN_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

// How often the node looks for containers and config dirs of instances that no
// longer exist (services/instances/orphan-sweep.ts), and how long one has to
// be missing from rest-api's list before it is removed.
export const ORPHAN_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const ORPHAN_KEEP_MS = 24 * 60 * 60 * 1000;

// Parallel S3 requests per sync (one instance's push/pull, or the plugin
// mirror), and how many instances one autosave pass pushes at once.
export const S3_SYNC_CONCURRENCY = 8;
export const AUTOSAVE_INSTANCE_CONCURRENCY = 2;

// Backstop cadence for services/obs/obs-event-listener.ts. The docker event stream
// attaches/detaches scene listeners live; this bounds how long a missed event
// (dropped stream, out-of-band status change) can leave an instance unwatched.
export const OBS_EVENT_RESYNC_INTERVAL_MS = 60 * 1000;

// How often containers are compared with the rows that should be running
// (services/docker/missed-deaths.ts), so how long a death that wasn't saved
// when it happened can leave an instance "running".
export const MISSED_DEATH_CHECK_INTERVAL_MS = 60 * 1000;

// Sequential delay between auto-restarts (boot reconcile, gpu-xserver
// recovery), so a node coming back after an outage doesn't slam the GPU/CPU
// with N simultaneous OBS launches.
export const RESTART_STAGGER_MS = 3000;

// How long the die handler waits before pushing and removing an instance's
// local config, so an out-of-band `docker restart` can re-link its container
// (services/docker/adopt.ts) before the bind-mounted dir disappears.
export const CONTAINER_RESTART_GRACE_MS = Number(process.env.CONTAINER_RESTART_GRACE_MS) || 15 * 1000;
