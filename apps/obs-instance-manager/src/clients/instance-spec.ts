import type { ContainerCreateOptions } from "dockerode";

// What an instance container looks like on this node. Production renders
// through the shared gpu-xserver (VirtualGL); the other values exist for
// running the whole stack on a dev box, e.g. WSL2 + Docker Desktop, where
// there is no NVIDIA DRM driver for a real Xorg. Everything defaults to
// production. The viewer is always Selkies (services/proxy/selkies-proxy.ts).

// xserver: render through VirtualGL on the node's shared gpu-xserver
//   (docker-compose.yml), OBS jailed in bwrap. Production.
// direct: hand the GPU straight to the container and let the image pick its
//   GL path (OBS_GL_MODE=d3d12 on WSL2). No gpu-xserver, no bwrap.
export type GpuMode = "xserver" | "direct";

export interface InstanceRuntime {
  image: string;
  gpuMode: GpuMode;
  // Passed to the container as OBS_GL_MODE in direct mode (software|d3d12).
  glMode: string;
  // Host dir bind-mounted read-only at /usr/lib/wsl for d3d12 (libd3d12.so);
  // Docker Desktop's GPU support brings CUDA/NVENC libs but not these.
  wslLibDir: string;
  configBase: string;
  pluginsDir: string;
  // SELKIES_* vars from the manager's own env, forwarded to Selkies
  // containers as overrides of the defaults below.
  selkiesOverrides: Record<string, string>;
  // The rest-api base this manager uses (REST_API_URL), handed to the OBS
  // plugin as SWL_API_URL.
  apiUrl: string;
  // Most processes and threads one instance may have at a time (Docker's
  // PidsLimit). null leaves Docker's default, which is no limit.
  pidsLimit: number | null;
}

export const DEFAULT_IMAGE = "ghcr.io/streamwizard/obs-cloud-container:latest";

export const OBS_WS_PORT_INTERNAL = 4455;
export const SELKIES_PORT_INTERNAL = 8080;

// Named volume backing the shared gpu-xserver's X11 socket directory --
// gpu-xserver itself is a plain static service in this repo's own
// docker-compose.yml (one per machine/GPU, alongside `api`/`cadvisor`), not
// something this API provisions at runtime. Read-only here since every
// instance container only ever consumes that socket via VirtualGL, never
// creates it.
const GPU_XSOCKET_VOLUME = "gpu-x11-socket";

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback: T): T {
  if (value === undefined || value === "") return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of ${allowed.join("|")}, got "${value}"`);
}

function positiveInt(name: string, value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  if (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  throw new Error(`${name} must be a whole number above 0, got "${value}"`);
}

export function runtimeFromEnv(env: Record<string, string | undefined> = process.env): InstanceRuntime {
  const selkiesOverrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // The password is per instance, never node-wide.
    if (key.startsWith("SELKIES_") && key !== "SELKIES_BASIC_AUTH_PASSWORD" && value !== undefined) {
      selkiesOverrides[key] = value;
    }
  }
  return {
    image: env.OBS_INSTANCE_IMAGE || DEFAULT_IMAGE,
    gpuMode: oneOf("OBS_GPU_MODE", env.OBS_GPU_MODE, ["xserver", "direct"], "xserver"),
    glMode: env.OBS_GL_MODE || "d3d12",
    wslLibDir: env.OBS_WSL_LIB_DIR || "/usr/lib/wsl",
    configBase: env.OBS_CONFIG_BASE || "/data/obs-configs",
    pluginsDir: env.PLUGINS_PATH || "/data/obs-plugins",
    selkiesOverrides,
    apiUrl: env.REST_API_URL || "",
    pidsLimit: positiveInt("OBS_INSTANCE_PIDS_LIMIT", env.OBS_INSTANCE_PIDS_LIMIT),
  };
}

export interface ContainerSpecInput {
  instanceId: string;
  containerName: string;
  resolution: string;
  obsWsPassword: string;
  // Selkies basic-auth password. rest-api stores it per instance (still
  // named vnc_password there); the proxy adds it as the Authorization
  // header, so it never reaches the browser.
  viewerPassword: string;
  // Fresh per container (SWIRL-221); null when rest-api could not issue one.
  // Not in Env (docker inspect would show it): createContainer copies it in
  // as /run/swl-plugin-token (SWIRL-442); entrypoint.sh copies it to tmpfs on
  // every start, so a docker restart keeps it (SWIRL-463).
  pluginToken: string | null;
  memory_mb: number;
  cpu_quota: number;
  shmBytes: number;
  networkName: string;
  cpusetCpus?: string;
}

function selkiesEnv(resolution: string, overrides: Record<string, string>): string[] {
  const [width, height] = resolution.split("x");
  // Same settings the SW-202 evaluation settled on (the
  // docker-compose.yml of infra/obs-cloud-container). Basic auth stays on as a
  // second layer (the image enforces it): instances are on their own networks,
  // but the manager and shared containers (rest-api, ingest) join every one.
  //
  // The viewer is a fixed product, not a remote-desktop toolbox: no sidebar
  // or buttons, and the stream settings are locked so a value a
  // browser remembered from an earlier session can't override them either.
  // Selkies' lock syntax differs by type: one list item locks an enum, a
  // degenerate "a-a" range locks a number, "|locked" is for booleans only.
  // Anything else is logged as unparseable and silently replaced by the
  // built-in default.
  // No sharing links, gamepads, microphone, webcam or file transfer; the
  // clipboard stays, OBS users paste stream titles and URLs.
  //
  // Encoder settings come from the SW-202 benchmark: striped H.264 at 60 fps
  // used the least CPU and bandwidth of the video encoders, and 60 fps cost
  // little more than 30. Turbo mode (encode every frame, even unchanged ones)
  // only added CPU, so it is locked off. Selkies runs constant bitrate by
  // default, which ignores SELKIES_VIDEO_CRF; cap bandwidth with
  // SELKIES_VIDEO_BITRATE instead.
  const vars: Record<string, string> = {
    SELKIES_ENCODER: "h264enc-striped",
    SELKIES_FRAMERATE: "60-60",
    SELKIES_VIDEO_STREAMING_MODE: "false|locked",
    SELKIES_UI_SHOW_SIDEBAR: "false",
    SELKIES_UI_SHOW_CORE_BUTTONS: "false",
    SELKIES_ENABLE_SHARING: "false",
    SELKIES_GAMEPAD_ENABLED: "false",
    SELKIES_MICROPHONE_ENABLED: "false",
    SELKIES_WEBCAM_ENABLED: "false",
    SELKIES_FILE_TRANSFERS: "",
    SELKIES_AUDIO_DEVICE_NAME: "obs_sink.monitor",
    SELKIES_AUDIO_REDUNDANCY: "true",
    // Xvfb cannot add RANDR modes, so the client must not resize the desktop.
    SELKIES_MANUAL_RESOLUTION: "true|locked",
    SELKIES_MANUAL_WIDTH: width ?? "1920",
    SELKIES_MANUAL_HEIGHT: height ?? "1080",
    ...overrides,
    SELKIES_PORT: String(SELKIES_PORT_INTERNAL),
  };
  return Object.entries(vars).map(([k, v]) => `${k}=${v}`);
}

export function buildContainerSpec(input: ContainerSpecInput, rt: InstanceRuntime): ContainerCreateOptions {
  const { instanceId, containerName, resolution, obsWsPassword, viewerPassword, memory_mb, cpu_quota } = input;
  const memoryBytes = memory_mb * 1024 * 1024;
  const xserver = rt.gpuMode === "xserver";
  const d3d12 = !xserver && rt.glMode === "d3d12";

  const env = [
    `RESOLUTION=${resolution}`,
    `OBS_WEBSOCKET_PORT=${OBS_WS_PORT_INTERNAL}`,
    `OBS_WEBSOCKET_PASSWORD=${obsWsPassword}`,
    // :10, not :0 -- :0 is reserved for the shared gpu-xserver's real
    // Xorg (see docker-compose.yml); each instance's own Xvfb lives here.
    `DISPLAY_NUM=:10`,
    ...(xserver ? [] : [`OBS_GL_MODE=${rt.glMode}`, `NVIDIA_DRIVER_CAPABILITIES=all`]),
    ...selkiesEnv(resolution, rt.selkiesOverrides),
    // After the overrides, so a node's own SELKIES_* env can't replace it.
    `SELKIES_BASIC_AUTH_PASSWORD=${viewerPassword}`,
    ...(input.pluginToken ? [`SWL_API_URL=${rt.apiUrl}`] : []),
  ];

  const exposedPorts = [SELKIES_PORT_INTERNAL, OBS_WS_PORT_INTERNAL];

  return {
    name: containerName,
    Image: rt.image,
    Env: env,
    HostConfig: {
      // Direct mode gets the GPU from DeviceRequests alone (`--gpus all`),
      // which is also all Docker Desktop needs.
      ...(xserver ? { Runtime: "nvidia" } : {}),
      ShmSize: input.shmBytes,
      // bwrap does not need NET_RAW; dropping it blocks ARP and raw-socket spoofing.
      CapDrop: ["NET_RAW"],
      ...(xserver
        ? {
            // SYS_ADMIN is required by OBS's browser-source plugin, which ships a
            // setuid-root chrome-sandbox binary (standard Chromium sandboxing).
            // NET_ADMIN and SYS_PTRACE are required because bwrap (entrypoint.sh)
            // acquires its capability bundle via a single capset() call that fails
            // entirely if any one of SYS_ADMIN/NET_ADMIN/SYS_PTRACE/SETUID/SETGID/
            // SYS_CHROOT is missing from the container's capability set.
            CapAdd: ["SYS_ADMIN", "NET_ADMIN", "SYS_PTRACE"],
            // Docker's default AppArmor and seccomp profiles both block the
            // userns/capset syscalls bwrap needs to jail OBS (entrypoint.sh),
            // independent of CapAdd above.
            SecurityOpt: ["apparmor=unconfined", "seccomp=unconfined"],
          }
        : {}),
      // Pin swap to the memory limit so a container can't exceed it by swapping.
      Memory: memoryBytes,
      MemoryReservation: memoryBytes,
      MemorySwap: memoryBytes,

      NanoCpus: Math.round(cpu_quota * 1000000000),
      // NanoCpus alone caps CPU *time* but leaves affinity at every host core,
      // so OBS/Chromium/Qt size their thread pools for the whole node. Pinning
      // the same core count the quota buys keeps nproc honest -- see
      // allocateCpuset in docker.ts.
      ...(input.cpusetCpus ? { CpusetCpus: input.cpusetCpus } : {}),
      // Counts threads too, so it covers everything OBS, its browser sources
      // and the viewer run in the container.
      ...(rt.pidsLimit !== null ? { PidsLimit: rt.pidsLimit } : {}),

      Binds: [
        `${rt.configBase}/${instanceId}/obs-studio:/home/app/.config/obs-studio`,
        // Shared, read-only across all instances on this node — synced once via
        // syncPlugins() instead of duplicating plugin binaries per instance.
        `${rt.pluginsDir}:/home/app/.config/obs-studio/plugins:ro`,
        // Read-only: this instance only ever consumes the shared gpu-xserver's
        // X11 socket (a static service in docker-compose.yml), never creates it.
        ...(xserver ? [`${GPU_XSOCKET_VOLUME}:/opt/gpu-xsocket:ro`] : []),
        ...(d3d12 ? [`${rt.wslLibDir}:/usr/lib/wsl:ro`] : []),
        // Persists whatever the user drops into OBS's media folder (Add
        // Source > local files, etc.) across stop/start -- synced to S3
        // alongside the obs-studio config, see obs-config.ts.
        `${rt.configBase}/${instanceId}/media:/home/app/media`,
      ],

      DeviceRequests: [
        {
          Driver: "nvidia",
          Count: -1,
          // FIX: Wrap the strings in a nested array to satisfy the string[][] type definition
          Capabilities: [xserver ? ["gpu", "utility", "video", "display"] : ["gpu"]],
        },
      ],
    },
    ExposedPorts: Object.fromEntries(exposedPorts.map((p) => [`${p}/tcp`, {}])),
    NetworkingConfig: {
      EndpointsConfig: {
        [input.networkName]: {},
      },
    },
  };
}
