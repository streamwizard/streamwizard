import { test, expect, mock, beforeEach } from "bun:test";

// Import-time env requirements of the transitive module graph.
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

// The real @/clients/docker runs, with only Docker's own answer stubbed, so the
// test covers stopContainer's 304 handling as stopInstance sees it.
const updates: Record<string, unknown>[] = [];
const lifecycle: string[] = [];
const steps: string[] = [];
let row: Record<string, unknown> | null = null;
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async () => row,
  updateInstance: async (_id: string, patch: Record<string, unknown>) => {
    steps.push("mark stopped");
    updates.push(patch);
    return { ...instance, ...patch };
  },
}));
mock.module("@/clients/streamwizard-api/events", () => ({
  broadcastLifecycle: (_i: string, action: string) => {
    lifecycle.push(action);
  },
}));
mock.module("@/services/storage/obs-config", () => ({
  clearStreamKey: async () => {
    steps.push("clear key");
  },
  persistAndRemoveLocalConfig: async () => {
    steps.push("persist");
    return persisted;
  },
}));
mock.module("@/clients/streamwizard-api/plugin-token", () => ({ apiRevokePluginToken: async () => {} }));
let persisted = true;

const { docker } = await import("@/clients/docker");
const { stopInstance } = await import("./stop-instance");
const { withInstanceLock } = await import("@/utils/instance-lock");

const instance = { id: "inst-1", user_id: "user-1", container_id: "exited-container", status: "running" } as any;

// Records what is asked of Docker, per container id.
function fakeDocker(stop: () => Promise<void> = async () => {}): void {
  docker.getContainer = ((id: string) => ({
    stop: async () => {
      steps.push(`stop ${id}`);
      await stop();
    },
    inspect: async () => ({}),
    remove: async () => {
      steps.push(`remove ${id}`);
    },
  })) as unknown as typeof docker.getContainer;
}

beforeEach(() => {
  updates.length = 0;
  lifecycle.length = 0;
  steps.length = 0;
  persisted = true;
  row = { ...instance };
});

test("stops OBS, clears the key and saves the config before the container goes", async () => {
  fakeDocker();
  await stopInstance(instance);
  expect(steps).toEqual(["stop exited-container", "clear key", "persist", "remove exited-container", "mark stopped"]);
});

test("a config that can't be saved doesn't keep the container", async () => {
  fakeDocker();
  persisted = false;
  const result = await stopInstance(instance);
  expect(result.status).toBe("stopped");
  expect(steps).toContain("remove exited-container");
});

test("a stop that waited for a start stops the container that start made", async () => {
  fakeDocker();
  const starting = withInstanceLock(instance.id, async () => {
    row = { ...instance, container_id: "new-container" };
  });
  await Promise.all([starting, stopInstance(instance)]);
  expect(steps).toEqual(["stop new-container", "clear key", "persist", "remove new-container", "mark stopped"]);
});

test("a stop that waited for another stop has nothing left to do", async () => {
  fakeDocker();
  const stopping = withInstanceLock(instance.id, async () => {
    row = { ...instance, container_id: null, status: "stopped" };
  });
  const [, result] = await Promise.all([stopping, stopInstance(instance)]);
  expect(result).toMatchObject({ container_id: null, status: "stopped" });
  expect(steps).toEqual([]);
  expect(lifecycle).toEqual([]);
});

test("stop on a container Docker reports as already stopped (304) marks the row stopped", async () => {
  fakeDocker(async () => {
    throw Object.assign(new Error("(HTTP code 304) container already stopped"), { statusCode: 304 });
  });

  const result = await stopInstance(instance);

  expect(updates).toEqual([{ container_id: null, status: "stopped" }]);
  expect(result.status).toBe("stopped");
  expect(lifecycle).toEqual(["stopping", "stopped"]);
});
