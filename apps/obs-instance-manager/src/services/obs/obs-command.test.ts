import { test, expect, mock, beforeEach } from "bun:test";
import type { ObsCommand } from "@repo/obs-node-contract/command";

// The password comes from rest-api now; these cover the paths where it can't
// be had. Both must fail as a 502 before any obs-websocket connection.
let connects = 0;
let secretsError: Error | null = null;
let obsWsPassword: string | null = "secret";
let callError: Error | null = null;

mock.module("obs-websocket-js", () => ({
  default: class {
    async connect() {
      connects++;
    }
    async call() {
      if (callError) throw callError;
      return {};
    }
    async disconnect() {}
    once() {}
  },
}));
mock.module("@/clients/docker", () => ({
  instanceTarget: (containerName: string, port: number) => `${containerName}:${port}`,
  OBS_WS_PORT_INTERNAL: 4455,
}));
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => {
    if (secretsError) throw secretsError;
    return { obs_ws_password: obsWsPassword, vnc_password: "vnc" };
  },
}));

const { executeObsCommands, ObsCommandError } = await import("./obs-command");

const instance = { id: "inst-1", container_name: "obs-instance-inst-1", status: "running" } as never;
const commands: ObsCommand[] = [{ request: "GetCurrentProgramScene" }];

beforeEach(() => {
  connects = 0;
  secretsError = null;
  obsWsPassword = "secret";
  callError = null;
});

test("secrets call fails: 502 ObsCommandError, no connection", async () => {
  secretsError = new Error("Request failed with status code 503");

  const err = await executeObsCommands(instance, commands).catch((e) => e);

  expect(err).toBeInstanceOf(ObsCommandError);
  expect(err.status).toBe(502);
  expect(connects).toBe(0);
});

test("no OBS WebSocket password: 502 ObsCommandError, no connection", async () => {
  obsWsPassword = null;

  const err = await executeObsCommands(instance, commands).catch((e) => e);

  expect(err).toBeInstanceOf(ObsCommandError);
  expect(err.message).toContain("missing OBS WebSocket password");
  expect(err.status).toBe(502);
  expect(connects).toBe(0);
});

// Shaped like obs-websocket-js's OBSWebSocketError (code = request status).
class FakeObsWsError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

test("OBS refuses a request: result carries the obs-websocket status code", async () => {
  callError = new FakeObsWsError(600, "No source was found by the name of `Gone`.");

  const results = await executeObsCommands(instance, [{ request: "SetCurrentProgramScene", params: { sceneName: "Gone" } }]);

  expect(results).toEqual([{ ok: false, error: "No source was found by the name of `Gone`.", code: 600 }]);
});

test("a failure without a numeric code has no code field", async () => {
  callError = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });

  const results = await executeObsCommands(instance, commands);

  expect(results).toEqual([{ ok: false, error: "socket hang up" }]);
});
