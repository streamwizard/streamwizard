import { test, expect, mock, beforeEach } from "bun:test";

// Import-time env requirements of the transitive module graph.
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

let byName: { id: string; running: boolean } | null = null;
let lookupError: Error | null = null;
let removeError: Error | null = null;
let statusAfterRemove = "not_found";
const calls = { stop: [] as string[], remove: [] as string[], deleted: [] as string[], localRemoved: [] as string[], s3Removed: [] as string[] };
const logged: unknown[][] = [];

mock.module("@/clients/docker", () => ({
  findContainerByName: async () => {
    if (lookupError) throw lookupError;
    return byName;
  },
  getContainerStatus: async () => statusAfterRemove,
  stopContainer: async (id: string) => {
    calls.stop.push(id);
  },
  removeContainer: async (id: string) => {
    calls.remove.push(id);
    if (removeError) throw removeError;
  },
  markApiStopping: () => {},
  clearApiStopping: () => {},
}));
mock.module("@/clients/s3", () => ({ forgetInstanceStorage: () => {} }));
mock.module("@/clients/streamwizard-api/instances", () => ({
  deleteInstance: async (id: string) => {
    calls.deleted.push(id);
  },
}));
mock.module("@/services/storage/obs-config", () => ({
  eraseLocalConfig: async (id: string) => {
    calls.localRemoved.push(id);
  },
  removeS3Config: async (_userId: string, id: string) => {
    calls.s3Removed.push(id);
  },
}));
mock.module("@/utils/logger", () => ({ log: (...args: unknown[]) => logged.push(args), debug: () => {} }));

const { destroyInstance } = await import("./destroy-instance");

const ID = "11111111-2222-4333-8444-555555555555";
const instance = { id: ID, user_id: "u1", container_name: `obs-instance-${ID}` } as any;

beforeEach(() => {
  byName = null;
  calls.stop = [];
  calls.remove = [];
  calls.deleted = [];
  calls.localRemoved = [];
  calls.s3Removed = [];
  logged.length = 0;
  lookupError = null;
  removeError = null;
  statusAfterRemove = "not_found";
});

test("removes the container named after the instance when container_id was cleared", async () => {
  // A `docker restart` outside the manager: the die handler cleared
  // container_id, the start never wrote it back, the container still runs.
  byName = { id: "restarted-container", running: true };

  await destroyInstance({ ...instance, container_id: null });

  expect(calls.stop).toEqual(["restarted-container"]);
  expect(calls.remove).toEqual(["restarted-container"]);
  expect(calls.deleted).toEqual([ID]);
});

test("uses container_id when no container has the instance's name", async () => {
  await destroyInstance({ ...instance, container_id: "known" });

  expect(calls.remove).toEqual(["known"]);
});

test("removes the container that has the name now, not the one the row still points at", async () => {
  // The delete waited for a start, which made a new container.
  byName = { id: "current", running: true };

  await destroyInstance({ ...instance, container_id: "previous" });

  expect(calls.remove).toEqual(["current"]);
});

test("removes the local config dir when there is no container", async () => {
  await destroyInstance({ ...instance, container_id: null });

  expect(calls.localRemoved).toEqual([ID]);
  expect(calls.s3Removed).toEqual([ID]);
  expect(calls.deleted).toEqual([ID]);
});

test("a container that is still there after a failed remove: nothing is erased, so the delete can be repeated", async () => {
  byName = { id: "stuck", running: true };
  removeError = new Error("docker timed out");
  statusAfterRemove = "running";

  await expect(destroyInstance({ ...instance, container_id: null })).rejects.toThrow("still there");

  expect(calls.localRemoved).toEqual([]);
  expect(calls.s3Removed).toEqual([]);
  expect(calls.deleted).toEqual([]);
  expect(logged).toContainEqual([
    "error",
    "failed to remove container of a deleted instance",
    { instanceId: ID, containerId: "stuck", error: "docker timed out" },
  ]);
});

test("a remove that fails because the container is already gone still deletes the row", async () => {
  removeError = new Error("(HTTP code 404) no such container");

  await destroyInstance({ ...instance, container_id: "gone" });

  expect(calls.deleted).toEqual([ID]);
});

test("Docker can't be asked: nothing is erased, so the delete can be repeated", async () => {
  lookupError = new Error("connect ENOENT docker.sock");

  await expect(destroyInstance({ ...instance, container_id: null })).rejects.toThrow("docker.sock");

  expect(calls.localRemoved).toEqual([]);
  expect(calls.s3Removed).toEqual([]);
  expect(calls.deleted).toEqual([]);
});

test("still deletes the row when no container exists", async () => {
  await destroyInstance({ ...instance, container_id: null });

  expect(calls.remove).toEqual([]);
  expect(calls.deleted).toEqual([ID]);
});
