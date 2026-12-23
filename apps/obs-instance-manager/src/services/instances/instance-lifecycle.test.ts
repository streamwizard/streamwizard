import { test, expect, mock, beforeEach } from "bun:test";

// Import-time env requirements of the transitive module graph.
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

// Docker is the only thing the start flow consults to decide between
// adopting an existing container and creating a new one, so it's the
// observable surface here. Everything that would touch S3/the panel/the
// config dir is stubbed and counted.
type Existing = { id: string; running: boolean } | null;
let existing: Existing = null;
// When non-empty, successive findContainerByName calls consume this queue
// before falling back to `existing` -- lets a test change Docker's answer
// between the pre-create probe and the post-failure probe.
let probeQueue: Existing[] = [];
let createError: Error | null = null;
let startError: Error | null = null;
let pullError: Error | null = null;
let pulledConfig = true;
let failStatus: string | null = null;
let statusAtPull: unknown;
const calls = {
  createContainer: 0,
  startContainer: 0,
  removeContainer: [] as string[],
  removeLocalConfig: 0,
  clearStreamKey: 0,
  pullObsConfig: 0,
  injectObsWsPassword: 0,
  updates: [] as Record<string, unknown>[],
  lifecycle: [] as string[],
};

mock.module("@/clients/docker", () => ({
  findContainerByName: async () => (probeQueue.length ? probeQueue.shift()! : existing),
  createContainer: async (opts: { obsWsPassword?: string; viewerPassword?: string; pluginToken?: string | null }) => {
    calls.createContainer++;
    containerTokens.push(opts.pluginToken);
    containerPasswords.push({ obsWsPassword: opts.obsWsPassword, viewerPassword: opts.viewerPassword });
    if (createError) throw createError;
    return "new-container";
  },
  startContainer: async () => {
    calls.startContainer++;
    if (startError) throw startError;
  },
  removeContainer: async (id: string) => {
    calls.removeContainer.push(id);
  },
  stopContainer: async () => {},
  markApiStopping: () => {},
  clearApiStopping: () => {},
}));
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async () => ({ ...instance, container_id: "c1" }),
  updateInstance: async (_id: string, patch: Record<string, unknown>) => {
    calls.updates.push(patch);
    if (patch.status === failStatus) throw new Error("rest-api down");
    return { ...instance, ...patch };
  },
}));
mock.module("@/clients/streamwizard-api/events", () => ({
  broadcastLifecycle: (_i: string, action: string) => {
    calls.lifecycle.push(action);
  },
}));
// rest-api decrypts the passwords; the node only reads them back.
let secrets: { obs_ws_password: string | null; vnc_password: string } = { obs_ws_password: "obs-pw", vnc_password: "vnc-pw" };
let secretsError: Error | null = null;
const containerPasswords: { obsWsPassword?: string; viewerPassword?: string }[] = [];
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => {
    if (secretsError) throw secretsError;
    return secrets;
  },
}));
mock.module("@/services/storage/obs-config", () => ({
  pullObsConfig: async () => {
    calls.pullObsConfig++;
    statusAtPull = calls.updates.at(-1)?.status;
    if (pullError) throw pullError;
  },
  hasPulledConfig: async () => pulledConfig,
  removeLocalConfig: async () => {
    calls.removeLocalConfig++;
  },
  injectObsWsPassword: async () => {
    calls.injectObsWsPassword++;
  },
  injectStreamKey: async () => {},
  clearStreamKey: async () => {
    calls.clearStreamKey++;
  },
  persistAndRemoveLocalConfig: async () => true,
}));
// rest-api's plugin-token routes (SWIRL-221).
const containerTokens: (string | null | undefined)[] = [];
let tokenError: Error | null = null;
let revokeError: Error | null = null;
const tokenCalls = { issue: 0, revoke: [] as string[] };
mock.module("@/clients/streamwizard-api/plugin-token", () => ({
  apiIssuePluginToken: async () => {
    tokenCalls.issue++;
    if (tokenError) throw tokenError;
    return `swlp_token${tokenCalls.issue}`;
  },
  apiRevokePluginToken: async (id: string) => {
    tokenCalls.revoke.push(id);
    if (revokeError) throw revokeError;
  },
}));
const logged: unknown[][] = [];
mock.module("@/utils/logger", () => ({
  log: (...args: unknown[]) => logged.push(args),
  debug: () => {},
}));
mock.module("@/services/storage/plugins", () => ({ syncPlugins: async () => {} }));
// Both names so the stub matches main (getStreamKey) and the stream-key-scope
// branch (requireStreamKey) without a rebase-time edit.
let streamKeyError: Error | null = null;
mock.module("./twitch", () => ({
  getStreamKey: async () => "live_key",
  requireStreamKey: async () => {
    if (streamKeyError) throw streamKeyError;
    return "live_key";
  },
  StreamKeyNotGrantedError: class extends Error {},
}));

const { restartInstance } = await import("./instance-lifecycle");
const { isInstanceLocked } = await import("@/utils/instance-lock");
const { stopInstance } = await import("./stop-instance");

const instance = {
  id: "inst-1",
  user_id: "user-1",
  node_id: "node-1",
  container_id: "old-container",
  container_name: "obs-instance-inst-1",
  resolution: "1920x1080",
  status: "error",
  vram_allocated_mb: 4096,
  memory_mb: 4096,
  cpu_quota: 2,
  shm_size: "2g",
  config_template: null,
  subscription_id: "sub-1",
} as any;

beforeEach(() => {
  existing = null;
  probeQueue = [];
  createError = null;
  startError = null;
  pullError = null;
  pulledConfig = true;
  failStatus = null;
  calls.removeLocalConfig = 0;
  calls.clearStreamKey = 0;
  streamKeyError = null;
  secrets = { obs_ws_password: "obs-pw", vnc_password: "vnc-pw" };
  secretsError = null;
  containerPasswords.length = 0;
  containerTokens.length = 0;
  tokenError = null;
  revokeError = null;
  tokenCalls.issue = 0;
  tokenCalls.revoke = [];
  logged.length = 0;
  calls.createContainer = 0;
  calls.startContainer = 0;
  calls.removeContainer = [];
  calls.pullObsConfig = 0;
  calls.injectObsWsPassword = 0;
  calls.updates = [];
  calls.lifecycle = [];
});

test("no existing container: creates, starts, marks running", async () => {
  const updated = await restartInstance(instance);
  expect(updated.status).toBe("running");
  expect(calls.createContainer).toBe(1);
  expect(calls.startContainer).toBe(1);
  expect(calls.updates).toEqual([{ status: "creating" }, { container_id: "new-container", status: "running" }]);
  expect(calls.lifecycle).toEqual(["starting", "started"]);
});

test("a fresh start is \"creating\" before the slow config pull, so status readers see it starting", async () => {
  statusAtPull = undefined;
  await restartInstance(instance);
  expect(statusAtPull).toBe("creating");
});

test("running container already exists: adopts it without touching config", async () => {
  existing = { id: "live-container", running: true };
  const updated = await restartInstance(instance);
  expect(updated.status).toBe("running");
  expect(updated.container_id).toBe("live-container");
  expect(calls.createContainer).toBe(0);
  expect(calls.pullObsConfig).toBe(0);
  expect(calls.injectObsWsPassword).toBe(0);
  expect(calls.removeContainer).toEqual([]);
  expect(calls.updates).toEqual([{ container_id: "live-container", status: "running" }]);
  expect(calls.lifecycle).toEqual(["started"]);
});

test("stale exited container: removed, then a fresh one is created", async () => {
  existing = { id: "dead-container", running: false };
  const updated = await restartInstance(instance);
  expect(updated.status).toBe("running");
  expect(calls.removeContainer).toEqual(["dead-container"]);
  expect(calls.createContainer).toBe(1);
});

test("saved config can't be pulled: the start fails instead of booting without it", async () => {
  pullError = new Error("connect ECONNREFUSED s3");
  await expect(restartInstance(instance)).rejects.toThrow("Couldn't load your saved OBS settings");
  expect(calls.createContainer).toBe(0);
  expect(calls.updates).toEqual([{ status: "creating" }, { status: "error" }]);
  expect(calls.lifecycle).toEqual(["starting", "error"]);
});

test("a failed start removes its container and clears the stream key, also when the status can't be saved", async () => {
  startError = new Error("no GPU");
  failStatus = "error";
  await expect(restartInstance(instance)).rejects.toThrow("no GPU");
  expect(calls.removeContainer).toEqual(["new-container"]);
  expect(calls.clearStreamKey).toBe(1);
  expect(calls.lifecycle).toEqual(["starting", "error"]);
});

test("a running container nobody linked, on a dir no pull made: replaced, with its blank config", async () => {
  existing = { id: "blank-container", running: true };
  pulledConfig = false;
  const updated = await restartInstance({ ...instance, container_id: null });
  expect(calls.removeContainer).toEqual(["blank-container"]);
  expect(calls.removeLocalConfig).toBe(1);
  expect(updated).toMatchObject({ container_id: "new-container", status: "running" });
});

test("a running container the row points at is adopted, manifest or not", async () => {
  existing = { id: "old-container", running: true };
  pulledConfig = false;
  const updated = await restartInstance(instance);
  expect(updated).toMatchObject({ container_id: "old-container", status: "running" });
  expect(calls.createContainer).toBe(0);
});

test("create fails and nothing is running: marks error and rethrows", async () => {
  createError = new Error("docker down");
  await expect(restartInstance(instance)).rejects.toThrow("docker down");
  expect(calls.updates).toEqual([{ status: "creating" }, { status: "error" }]);
  expect(calls.lifecycle).toEqual(["starting", "error"]);
});

test("create fails but a running container appeared: adopts instead of marking error", async () => {
  createError = new Error("Conflict. The container name is already in use");
  // Docker says nothing exists at the pre-check, then a running one at the
  // post-failure check (the race the guard exists for).
  probeQueue = [null, { id: "winner", running: true }];
  const updated = await restartInstance(instance);
  expect(updated.status).toBe("running");
  expect(updated.container_id).toBe("winner");
  expect(calls.createContainer).toBe(1);
  expect(calls.updates).toEqual([{ status: "creating" }, { container_id: "winner", status: "running" }]);
  expect(calls.lifecycle).not.toContain("error");
});

test("isInstanceLocked is true only while a start is in flight", async () => {
  expect(isInstanceLocked(instance.id)).toBe(false);
  const p = restartInstance(instance);
  expect(isInstanceLocked(instance.id)).toBe(true);
  await p;
  // The lock map entry is cleared on a microtask after settle.
  await new Promise((r) => setTimeout(r, 0));
  expect(isInstanceLocked(instance.id)).toBe(false);
});

test("stream key refused: rethrows before any broadcast, config write or status change", async () => {
  streamKeyError = new Error("Connect Twitch first");
  await expect(restartInstance(instance)).rejects.toThrow("Connect Twitch first");
  expect(calls.lifecycle).toEqual([]);
  expect(calls.pullObsConfig).toBe(0);
  expect(calls.injectObsWsPassword).toBe(0);
  expect(calls.createContainer).toBe(0);
  expect(calls.updates).toEqual([]);
});

test("passes the passwords from rest-api into the container", async () => {
  await restartInstance(instance);
  expect(containerPasswords).toEqual([{ obsWsPassword: "obs-pw", viewerPassword: "vnc-pw" }]);
});

test("secrets call fails: refuses the start before any broadcast or side effect", async () => {
  secretsError = new Error("Request failed with status code 503");
  await expect(restartInstance(instance)).rejects.toThrow("Could not load the instance's passwords from rest-api");
  expect(calls.lifecycle).toEqual([]);
  expect(calls.pullObsConfig).toBe(0);
  expect(calls.createContainer).toBe(0);
  expect(calls.updates).toEqual([]);
});

test("missing websocket password: rethrows before any broadcast or side effect", async () => {
  secrets = { obs_ws_password: null, vnc_password: "vnc-pw" };
  await expect(restartInstance(instance)).rejects.toThrow(
    "missing OBS WebSocket password"
  );
  expect(calls.lifecycle).toEqual([]);
  expect(calls.pullObsConfig).toBe(0);
  expect(calls.updates).toEqual([]);
});

test("plugin token: each new container gets a fresh one", async () => {
  await restartInstance(instance);
  await restartInstance(instance);
  expect(containerTokens).toEqual(["swlp_token1", "swlp_token2"]);
});

test("plugin token: an adopted running container keeps its token", async () => {
  existing = { id: "live-container", running: true };
  await restartInstance(instance);
  expect(tokenCalls.issue).toBe(0);
});

test("plugin token call fails: the instance still starts, without a token, token never logged", async () => {
  tokenError = Object.assign(new Error("Request failed with status code 503"), { response: { status: 503 } });
  const updated = await restartInstance(instance);
  expect(updated.status).toBe("running");
  expect(containerTokens).toEqual([null]);
  expect(logged).toContainEqual([
    "warn",
    "plugin token issue failed, starting without plugin token",
    { instanceId: "inst-1", status: 503 },
  ]);
});

test("stop revokes the plugin token; a failed revoke does not block the stop", async () => {
  revokeError = new Error("rest-api down");
  const stopped = await stopInstance({ ...instance, container_id: "c1" });
  expect(stopped.status).toBe("stopped");
  expect(tokenCalls.revoke).toEqual(["inst-1"]);
  expect(JSON.stringify(logged)).not.toContain("swlp_");
});
