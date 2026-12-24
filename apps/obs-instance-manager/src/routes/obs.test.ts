import { test, expect, mock, beforeEach, spyOn } from "bun:test";
import { REFUSED_BODIES } from "@repo/obs-node-contract/cases/command";
import { Hono } from "hono";

// Import-time env requirements of the transitive module graph
// (s3/node clients validate on import).
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

// The route pulls in the streamwizard-api client, which needs
// REST_API_URL/NODE_API_KEY at import time; stub the client modules so the
// tests exercise auth + validation + lookup wiring without a panel.
let mockInstance: Record<string, unknown> | null = null;
let lookupMs = 0;
const unused = () => {
  throw new Error("not stubbed");
};
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async () => {
    await Bun.sleep(lookupMs);
    return mockInstance;
  },
  listUserInstances: unused,
  listNodeInstances: unused,
  getInstanceById: unused,
  insertInstance: unused,
  updateInstance: unused,
  updateInstanceByContainerId: unused,
  deleteInstance: unused,
  countActiveInstances: unused,
  listUnentitledInstanceIds: unused,
}));
mock.module("@/clients/streamwizard-api/users", () => ({
  isAdmin: unused,
  canInteractCloudObs: unused,
  getStreamKey: unused,
}));
mock.module("@/clients/streamwizard-api/nodes", () => ({
  getNode: unused,
  postReconcileReport: unused,
}));
mock.module("@/clients/streamwizard-api/subscriptions", () => ({
  getSubscriptionLimits: unused,
}));

// Command-key auth is exercised through its two observable states here; the
// hash-loading/refresh logic itself lives in services/auth/command-key.ts.
let keyLoaded = true;
const COMMAND_KEY = "good-command-key";
mock.module("@/services/auth/command-key", () => ({
  verifyCommandKey: async (token: string) => keyLoaded && token === COMMAND_KEY,
  hasCommandKey: () => keyLoaded,
  loadCommandKeyHash: async () => {},
  startCommandKeyRefresh: () => {},
}));

const { default: obs } = await import("./obs");
const { parseObsCommandBody, ObsCommandError } = await import("@/services/obs/obs-command");

function makeApp() {
  const app = new Hono();
  app.route("/obs", obs);
  return app;
}

function commandRequest(auth: string | null, body: unknown) {
  return new Request("http://node/obs/instances/inst-1/command", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: auth } : {}),
    },
    body: JSON.stringify(body),
  });
}

const validBody = { commands: [{ request: "GetSceneList" }] };

beforeEach(() => {
  keyLoaded = true;
  mockInstance = null;
  lookupMs = 0;
});

test("503 when the command key hasn't loaded yet", async () => {
  keyLoaded = false;
  const res = await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, validBody));
  expect(res.status).toBe(503);
});

test("401 on wrong or missing key", async () => {
  const app = makeApp();
  expect((await app.fetch(commandRequest("Bearer nope", validBody))).status).toBe(401);
  expect((await app.fetch(commandRequest(null, validBody))).status).toBe(401);
});

test("400 on non-whitelisted request", async () => {
  const res = await makeApp().fetch(
    commandRequest(`Bearer ${COMMAND_KEY}`, { commands: [{ request: "SetProfileParameter" }] }),
  );
  expect(res.status).toBe(400);
});

test("400 on empty or malformed commands", async () => {
  const app = makeApp();
  expect((await app.fetch(commandRequest(`Bearer ${COMMAND_KEY}`, { commands: [] }))).status).toBe(400);
  expect((await app.fetch(commandRequest(`Bearer ${COMMAND_KEY}`, {}))).status).toBe(400);
});

test("404 on unknown instance", async () => {
  mockInstance = null;
  const res = await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, validBody));
  expect(res.status).toBe(404);
});

test("409 when instance is not running", async () => {
  mockInstance = { id: "inst-1", status: "stopped", container_name: "obs-x" };
  const res = await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, validBody));
  expect(res.status).toBe(409);
});

test("502 when running instance is missing the obs-ws password", async () => {
  mockInstance = { id: "inst-1", status: "running", container_name: "obs-x" };
  const res = await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, validBody));
  expect(res.status).toBe(502);
});

test("parseObsCommandBody accepts the full whitelist and passes params through", () => {
  const { commands: cmds } = parseObsCommandBody({ commands: [
    { request: "SetCurrentProgramScene", params: { sceneUuid: "u-1" } },
    { request: "GetCurrentProgramScene" },
    { request: "GetSceneList" },
    { request: "GetSceneItemList", params: { sceneUuid: "u-1" } },
    { request: "GetGroupSceneItemList", params: { sceneName: "Overlay group" } },
    { request: "SetSceneItemEnabled", params: { sceneUuid: "u-1", sceneItemId: 3, sceneItemEnabled: false } },
    { request: "GetStreamStatus" },
    { request: "StopStream" },
  ] });
  expect(cmds).toHaveLength(8);
  expect(cmds[0]!.params).toEqual({ sceneUuid: "u-1" });
});

test("parseObsCommandBody rejects >10 commands and array params", () => {
  expect(() => parseObsCommandBody({ commands: Array(11).fill({ request: "GetSceneList" }) })).toThrow(ObsCommandError);
  expect(() => parseObsCommandBody({ commands: [{ request: "GetSceneList", params: [] }] })).toThrow(ObsCommandError);
});

test.each(Object.entries(REFUSED_BODIES))("400 on %s", async (_name, body) => {
  expect((await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, body))).status).toBe(400);
});

test("a field from a newer caller is ignored, not refused", async () => {
  const body = { commands: [{ request: "GetSceneList", later: 1 }], later: 2 };
  expect((await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, body))).status).toBe(404);
});

test("504 when finding the instance took all the time the caller has", async () => {
  mockInstance = { id: "inst-1", status: "running", container_name: "obs-x" };
  lookupMs = 30;
  const secrets = spyOn(await import("@/services/cache/instance-secrets-cache"), "getInstanceSecrets");
  secrets.mockResolvedValue({ obs_ws_password: "secret", vnc_password: "vnc" });
  const res = await makeApp().fetch(commandRequest(`Bearer ${COMMAND_KEY}`, { ...validBody, budget_ms: 10 }));
  secrets.mockRestore();
  expect(res.status).toBe(504);
});
