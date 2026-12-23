import { test, expect, mock, beforeEach } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Import-time env requirements of the transitive module graph.
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.NODE_API_KEY ??= "test";
delete process.env.REST_API_URL; // skips the reconcile report POST
process.env.CONTAINER_RESTART_GRACE_MS = "40";
const BASE = await mkdtemp(join(tmpdir(), "adopt-test-"));
process.env.OBS_CONFIG_BASE = BASE;

const ID = "11111111-2222-4333-8444-555555555555";
const NAME = `obs-instance-${ID}`;

// One mutable row stands in for the database.
let rows: Record<string, any> = {};
let containers: any[] = [];
let containerStatus = "running";
const calls = { stop: [] as string[], remove: [] as string[], updates: [] as any[], persisted: [] as string[], networkLists: 0 };
let refreshFails = false;

mock.module("@/clients/docker", () => ({
  docker: {
    listContainers: async () => containers,
    listNetworks: async () => {
      calls.networkLists++;
      return [];
    },
  },
  isApiStopping: () => false,
  markApiStopping: () => {},
  clearApiStopping: () => {},
  stopContainer: async (id: string) => {
    calls.stop.push(id);
  },
  removeContainer: async (id: string) => {
    calls.remove.push(id);
  },
  getContainerStatus: async () => containerStatus,
}));
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async (id: string) => (rows[id] ? { ...rows[id] } : null),
  updateInstance: async (id: string, patch: any) => {
    calls.updates.push(patch);
    rows[id] = { ...rows[id], ...patch };
    return rows[id];
  },
  updateInstanceByContainerId: async (cid: string, patch: any) => {
    const row = Object.values(rows).find((r: any) => r.container_id === cid);
    if (!row) return null;
    Object.assign(row, patch);
    return { ...row };
  },
}));
mock.module("@/clients/streamwizard-api/events", () => ({ broadcastLifecycle: () => {} }));
mock.module("@/clients/streamwizard-api/nodes", () => ({ postReconcileReport: async () => {} }));
mock.module("@/services/cache/instance-cache", () => ({
  refreshNodeInstances: async () => {
    if (refreshFails) throw new Error("rest-api down");
    return Object.values(rows).map((r) => ({ ...r }));
  },
}));
mock.module("@/services/instances/instance-lifecycle", () => ({ restartInstance: async () => {} }));
mock.module("@/services/metrics/influx-metrics", () => ({ trackInstanceEvent: () => {} }));
mock.module("@/services/obs/obs-event-listener", () => ({ attachInstance: () => {}, detachInstance: () => {} }));
mock.module("@/services/docker/gpu-recovery", () => ({
  handleGpuXserverEvent: async () => {},
  queueIfGpuCorrelated: () => false,
}));
const { setAsideUnpulledConfig } = await import("@/services/storage/obs-config/set-aside");
const { hasPulledConfig } = await import("@/services/storage/obs-config/manifest");
mock.module("@/services/storage/obs-config", () => ({
  hasPulledConfig,
  setAsideUnpulledConfig,
  persistAndRemoveLocalConfig: async (_u: string, id: string) => {
    calls.persisted.push(id);
    await rm(join(BASE, id), { recursive: true, force: true });
  },
}));

const { handleContainerDieEvent, handleContainerStartEvent, handlePeerStartEvent } = await import("./event-listener");
const { reconcileContainers } = await import("./reconcile");
const { withInstanceLock } = await import("@/utils/instance-lock");

const event = (Action: string, id: string, exitCode = "143") =>
  JSON.stringify({ Action, Actor: { ID: id, Attributes: { name: NAME, exitCode } } });

async function writeConfig(): Promise<void> {
  await mkdir(join(BASE, ID, "obs-studio"), { recursive: true });
  await writeFile(join(BASE, ID, "obs-studio", "global.ini"), "x");
  await writeFile(join(BASE, ID, ".sync-manifest.json"), '{"version":1,"pulled":true,"config":{},"media":{}}');
}

// What Docker recreates for a removed bind source, plus a blank OBS writing into it.
async function writeBlankDir(): Promise<void> {
  await mkdir(join(BASE, ID, "obs-studio"), { recursive: true });
  await writeFile(join(BASE, ID, "obs-studio", "global.ini"), "blank");
}

beforeEach(async () => {
  rows = { [ID]: { id: ID, user_id: "u1", node_id: "n1", container_id: "old", status: "running" } };
  containers = [];
  containerStatus = "running";
  calls.stop = [];
  calls.remove = [];
  calls.updates = [];
  calls.persisted = [];
  calls.networkLists = 0;
  refreshFails = false;
  for (const dir of await readdir(BASE)) await rm(join(BASE, dir), { recursive: true, force: true });
});

test("docker restart: start inside the grace window re-links, die handler keeps the config dir", async () => {
  await writeConfig();

  const die = handleContainerDieEvent(event("die", "old"));
  await new Promise((r) => setTimeout(r, 5));
  expect(rows[ID].container_id).toBeNull();

  // `docker restart` keeps the container id.
  await handleContainerStartEvent(event("start", "old"));
  await die;

  expect(rows[ID]).toMatchObject({ container_id: "old", status: "running" });
  expect(calls.persisted).toEqual([]);
  expect(await Bun.file(join(BASE, ID, "obs-studio", "global.ini")).exists()).toBe(true);
});

test("start after the config dir was removed: container stopped and removed, row stays stopped", async () => {
  rows[ID] = { ...rows[ID], container_id: null, status: "stopped" };
  await writeBlankDir();

  await handleContainerStartEvent(event("start", "late"));

  expect(calls.stop).toEqual(["late"]);
  expect(calls.remove).toEqual(["late"]);
  expect(calls.updates).toEqual([]);
  expect(rows[ID].status).toBe("stopped");
  expect(await Bun.file(join(BASE, ID, "obs-studio", "global.ini")).exists()).toBe(false);
});

test("a container that is gone once the lock is free is not linked", async () => {
  await writeConfig();
  rows[ID] = { ...rows[ID], container_id: null, status: "error" };

  // Its start event waits for the start that made it, which fails and removes it.
  const starting = withInstanceLock(ID, async () => {
    await new Promise((r) => setTimeout(r, 5));
    containerStatus = "not_found";
  });
  await Promise.all([starting, handleContainerStartEvent(event("start", "failed"))]);

  expect(rows[ID]).toMatchObject({ container_id: null, status: "error" });
  expect(calls.updates).toEqual([]);
  expect(calls.remove).toEqual([]);
});

test("die then delete during the grace period: config is not pushed", async () => {
  await writeConfig();

  const die = handleContainerDieEvent(event("die", "old"));
  await new Promise((r) => setTimeout(r, 5));
  rows = {};
  await die;

  expect(calls.persisted).toEqual([]);
});

test("start for an API-started container (container_id set) does nothing", async () => {
  await handleContainerStartEvent(event("start", "old"));

  expect(calls.updates).toEqual([]);
  expect(calls.remove).toEqual([]);
});

test("reconcile adopts a running orphan whose config dir is still there", async () => {
  await writeConfig();
  rows[ID] = { ...rows[ID], container_id: null, status: "stopped" };
  containers = [{ Id: "orphan", Names: [`/${NAME}`], State: "running" }];

  await reconcileContainers("n1");

  expect(rows[ID]).toMatchObject({ container_id: "orphan", status: "running" });
  expect(calls.remove).toEqual([]);
});

test("reconcile removes a running orphan whose config dir is gone", async () => {
  rows[ID] = { ...rows[ID], container_id: null, status: "stopped" };
  await writeBlankDir();
  containers = [{ Id: "orphan", Names: [`/${NAME}`], State: "running" }];

  await reconcileContainers("n1");

  expect(calls.remove).toEqual(["orphan"]);
  expect(rows[ID]).toMatchObject({ container_id: null, status: "stopped" });
  expect(await readdir(BASE)).toEqual([`.set-aside-${ID}`]);
});

test("reconcile only logs an orphan with no DB row", async () => {
  rows = {};
  containers = [{ Id: "orphan", Names: [`/${NAME}`], State: "running" }];

  await reconcileContainers("n1");

  expect(calls.remove).toEqual([]);
  expect(calls.updates).toEqual([]);
});

test("reconcile marks a start the manager died in (creating, no container) as error", async () => {
  rows[ID] = { ...rows[ID], container_id: null, status: "creating" };

  await reconcileContainers("n1");

  expect(rows[ID]).toMatchObject({ container_id: null, status: "error" });
});

test("reconcile leaves a creating row whose container it just adopted running", async () => {
  await writeConfig();
  rows[ID] = { ...rows[ID], container_id: null, status: "creating" };
  containers = [{ Id: "orphan", Names: [`/${NAME}`], State: "running" }];

  await reconcileContainers("n1");

  expect(rows[ID]).toMatchObject({ container_id: "orphan", status: "running" });
});

test("reconcile marks a creating row whose container exited as error", async () => {
  rows[ID] = { ...rows[ID], container_id: "exited", status: "creating" };
  containerStatus = "stopped";

  await reconcileContainers("n1");

  expect(rows[ID]).toMatchObject({ container_id: "exited", status: "error" });
});

test("reconcile rejoins instance networks even when the DB read fails", async () => {
  refreshFails = true;
  await expect(reconcileContainers("n1")).rejects.toThrow("rest-api down");
  expect(calls.networkLists).toBe(1);
});

test("a start of a shared container rejoins the instance networks, other starts do not", async () => {
  process.env.OBS_SHARED_CONTAINERS = "net,ingest";
  const start = (name: string) => JSON.stringify({ Action: "start", Actor: { ID: "abc123", Attributes: { name } } });
  await handlePeerStartEvent(start("ingest"));
  expect(calls.networkLists).toBe(1);
  await handlePeerStartEvent(start(NAME));
  await handlePeerStartEvent(JSON.stringify({ Action: "die", Actor: { ID: "abc123", Attributes: { name: "net" } } }));
  expect(calls.networkLists).toBe(1);
  delete process.env.OBS_SHARED_CONTAINERS;
});
