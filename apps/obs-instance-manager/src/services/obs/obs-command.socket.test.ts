import { afterAll, beforeEach, expect, mock, test } from "bun:test";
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

const { executeObsCommands, obsBatch } = await import("./obs-command");

const DEADLINE_MS = obsBatch.deadlineMs;
/** One id per test: commands for the same instance wait for each other. */
const instance = (id: string) => ({ id, container_name: "obs-x", status: "running" }) as never;
const SCENES = [{ request: "GetSceneList" }];
const OK = { ok: true, response: { scenes: [] } };

/** What the fake OBS does with the next request or connection; "answer" when empty. */
let next: ("answer" | "close" | "quiet")[] = [];
let sayHello = true;
let received: string[] = [];
let opened = 0;
let closed = 0;
let onReceived: (() => void) | null = null;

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
      if (what === "answer") ws.send(JSON.stringify({ op: 7, d: { ...d, requestStatus: { result: true, code: 100 }, responseData: { scenes: [] } } }));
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
