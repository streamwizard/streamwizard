import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { COMMAND_CASES, LIVE } from "@repo/obs-node-contract/cases/command";
import type { ObsCommand } from "@repo/obs-node-contract/command";
import type { ServerWebSocket } from "bun";

// The real obs-websocket-js against a fake obs-websocket on an ephemeral port:
// what happens when OBS goes quiet or away halfway.

let fakePort = 0;
const json = await import("obs-websocket-js/json");
mock.module("obs-websocket-js", () => json); // the same client, with JSON on the wire instead of msgpack
mock.module("@/clients/docker", () => ({
  instanceTarget: () => `127.0.0.1:${fakePort}`,
  OBS_WS_PORT_INTERNAL: 4455,
}));
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => ({ obs_ws_password: "secret", vnc_password: "vnc" }),
}));

const { batchDeadline, executeObsCommands, obsBatch } = await import("./obs-command");

const DEADLINE_MS = obsBatch.deadlineMs;
/** One id per test: commands for the same instance wait for each other. */
const instance = (id: string) => ({ id, container_name: "obs-x", status: "running" }) as never;
const SCENES: ObsCommand[] = [{ request: "GetSceneList" }];
const OK = { ok: true, response: { scenes: [] } };

/** What the fake OBS does with the next request or connection; "answer" when empty. */
let next: ("answer" | "close" | "quiet")[] = [];
let sayHello = true;
let received: string[] = [];
let opened = 0;
let closed = 0;
let onReceived: (() => void) | null = null;
let onAir = LIVE;
/** What the fake OBS says when asked for its scene; null when it refuses. */
let sceneAnswer: () => Record<string, unknown> | null;

/** obs-websocket's answer to one request: the scenes, and for the rest an empty list. */
function fakeAnswer(requestType: string, requestData?: { sceneUuid?: string }) {
  const ok = (responseData?: object) => ({ requestStatus: { result: true, code: 100 }, responseData });
  if (requestType === "SetCurrentProgramScene") {
    const scenes = COMMAND_CASES.flatMap((c) => [c.onAir, c.onAirAfter]);
    onAir = scenes.find((s) => s.uuid === requestData?.sceneUuid)!;
    return ok();
  }
  if (requestType === "GetCurrentProgramScene") {
    const scene = sceneAnswer();
    return scene ? ok(scene) : { requestStatus: { result: false, code: 207, comment: "OBS is not ready" } };
  }
  return ok({ scenes: [] });
}

const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("no", { status: 400 })),
  websocket: {
    open(ws: ServerWebSocket) {
      opened++;
      if (sayHello) ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1 } }));
    },
    message(ws: ServerWebSocket, raw) {
      const { op, d } = JSON.parse(String(raw));
      if (op === 1) ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      if (op !== 6) return;
      received.push(d.requestType);
      onReceived?.();
      const what = next.shift() ?? "answer";
      if (what === "close") ws.close();
      if (what === "answer") ws.send(JSON.stringify({ op: 7, d: { ...d, ...fakeAnswer(d.requestType, d.requestData) } }));
    },
    close() {
      closed++;
    },
  },
});
fakePort = fake.port!;
// Not awaited: on Bun 1.3.12 (CI) this promise never settles here and the hook times out.
afterAll(() => {
  void fake.stop(true);
});

beforeEach(() => {
  next = [];
  sayHello = true;
  received = [];
  opened = closed = 0;
  onReceived = null;
  obsBatch.deadlineMs = DEADLINE_MS;
  onAir = LIVE;
  sceneAnswer = () => ({ sceneUuid: onAir.uuid, sceneName: onAir.name });
});

async function waitFor(condition: () => boolean) {
  const until = Date.now() + 2_000;
  while (!condition() && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
  expect(condition()).toBe(true);
}

test("OBS closes during a command: an answer at once, the rest isn't sent, and the next batch connects again", async () => {
  next = ["answer", "close"];
  const first = executeObsCommands(instance("closes"), [...SCENES, { request: "StopStream" }, ...SCENES]);
  const second = executeObsCommands(instance("closes"), SCENES);

  expect(await first).toEqual([OK, { ok: false, error: "timeout" }, { ok: false, error: "skipped" }]);
  expect(await second).toEqual([OK]);
  expect(received).toEqual(["GetSceneList", "StopStream", "GetSceneList"]);
  expect(opened).toBe(2);
});

test("OBS doesn't answer: the command ends at the deadline and the connection is closed", async () => {
  obsBatch.deadlineMs = 100;
  next = ["quiet"];

  expect(await executeObsCommands(instance("quiet"), [...SCENES, ...SCENES])).toEqual([
    { ok: false, error: "timeout" },
    { ok: false, error: "skipped" },
  ]);
  expect(received).toHaveLength(1);
  await waitFor(() => closed === 1);
  obsBatch.deadlineMs = DEADLINE_MS;
  expect(await executeObsCommands(instance("quiet"), SCENES)).toEqual([OK]);
});

test("a batch whose time ran out while it waited for an earlier one is never sent", async () => {
  next = ["quiet"];
  obsBatch.deadlineMs = 200;
  const first = executeObsCommands(instance("queue"), SCENES);
  await new Promise<void>((resolve) => (onReceived = resolve));
  obsBatch.deadlineMs = 1;
  const second = executeObsCommands(instance("queue"), [{ request: "StopStream" }]);

  await expect(second).rejects.toMatchObject({ status: 504 });
  expect(await first).toEqual([{ ok: false, error: "timeout" }]);
  expect(received).toEqual(["GetSceneList"]);
});

test("no hello in time: 502, and the open connection is closed", async () => {
  obsBatch.deadlineMs = 100;
  sayHello = false;

  await expect(executeObsCommands(instance("hello"), SCENES)).rejects.toMatchObject({ status: 502 });
  expect(opened).toBe(1);
  await waitFor(() => closed === 1);
});

test("a batch that arrives with its time already spent is never sent", async () => {
  const arrived = Date.now() - 100;
  await expect(executeObsCommands(instance("late"), SCENES, batchDeadline(50, arrived))).rejects.toMatchObject({ status: 504 });
  expect(opened).toBe(0);
});

test("the caller's budget shortens the deadline and never makes it longer", () => {
  expect(batchDeadline(1_000, 0)).toBe(1_000);
  expect(batchDeadline(undefined, 0)).toBe(DEADLINE_MS);
  expect(batchDeadline(60_000, 0)).toBe(DEADLINE_MS);
});

describe("a command with a condition on the scene", () => {
  test.each(COMMAND_CASES)("$name", async (c) => {
    onAir = c.onAir;
    expect(await executeObsCommands(instance(c.name), c.body.commands, batchDeadline(c.body.budget_ms))).toEqual(c.results);
    expect(onAir).toEqual(c.onAirAfter);
  });

  const guarded: ObsCommand[] = [{ request: "SetCurrentProgramScene", params: { sceneUuid: LIVE.uuid }, only_if_scene_in: [LIVE.uuid] }];

  test("an older OBS names the scene differently", async () => {
    sceneAnswer = () => ({ currentProgramSceneUuid: onAir.uuid, currentProgramSceneName: onAir.name });
    expect(await executeObsCommands(instance("older"), guarded)).toEqual([{ ok: true, response: {} }]);
  });

  test("OBS doesn't say which scene: not switched", async () => {
    sceneAnswer = () => ({ sceneName: "Live" });
    expect(await executeObsCommands(instance("no-uuid"), guarded)).toEqual([
      { ok: false, error: "scene_guard", current_scene: { uuid: null, name: "Live" } },
    ]);
    expect(received).toEqual(["GetCurrentProgramScene"]);
  });

  test("OBS refuses to say: its own code comes back, not switched", async () => {
    sceneAnswer = () => null;
    expect(await executeObsCommands(instance("refuses"), guarded)).toEqual([{ ok: false, error: "OBS is not ready", code: 207 }]);
    expect(received).toEqual(["GetCurrentProgramScene"]);
  });

  test("OBS goes quiet at the question: the switch was never sent", async () => {
    next = ["quiet"];
    expect(await executeObsCommands(instance("quiet-guard"), guarded, batchDeadline(100))).toEqual([{ ok: false, error: "skipped" }]);
    expect(received).toEqual(["GetCurrentProgramScene"]);
  });
});
