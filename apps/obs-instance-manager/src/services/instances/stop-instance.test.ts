import { test, expect, mock } from "bun:test";

// Import-time env requirements of the transitive module graph.
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

// The real @/clients/docker runs, with only Docker's own answer stubbed, so the
// test covers stopContainer's 304 handling as stopInstance sees it.
const updates: Record<string, unknown>[] = [];
const lifecycle: string[] = [];
mock.module("@/clients/streamwizard-api/instances", () => ({
  updateInstance: async (_id: string, patch: Record<string, unknown>) => {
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
  clearStreamKey: async () => {},
  persistAndRemoveLocalConfig: async () => true,
}));

const { docker } = await import("@/clients/docker");
const { stopInstance } = await import("./stop-instance");

const instance = { id: "inst-1", user_id: "user-1", container_id: "exited-container", status: "running" } as any;

test("stop on a container Docker reports as already stopped (304) marks the row stopped", async () => {
  docker.getContainer = (() => ({
    stop: async () => {
      throw Object.assign(new Error("(HTTP code 304) container already stopped"), { statusCode: 304 });
    },
    remove: async () => {},
  })) as unknown as typeof docker.getContainer;

  const result = await stopInstance(instance);

  expect(updates).toEqual([{ container_id: null, status: "stopped" }]);
  expect(result.status).toBe("stopped");
  expect(lifecycle).toEqual(["stopping", "stopped"]);
});
