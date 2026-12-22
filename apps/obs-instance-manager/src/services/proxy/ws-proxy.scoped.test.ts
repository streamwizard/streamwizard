import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";

// SWIRL-431: proxyRoute(..., scoped = true) end to end against a fake
// obs-websocket on an ephemeral port.

process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

const PASSWORD = "pw-under-test";
const AUTH = { challenge: "chal-123", salt: "salt-456" };
let fakePort = 0;
let secretsFail = false;

mock.module("@/clients/docker", () => ({
  instanceTarget: () => `127.0.0.1:${fakePort}`,
  OBS_WS_PORT_INTERNAL: 4455,
}));
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => {
    if (secretsFail) throw new Error("rest-api down");
    return { obs_ws_password: PASSWORD, vnc_password: "vnc" };
  },
}));

const { Hono } = await import("hono");
const { websocket } = await import("hono/bun");
const { proxyRoute } = await import("./ws-proxy");
const { issueTicket } = await import("@/services/auth/ws-tickets");

let fakeReceived: Record<string, any>[] = [];
let fake: Server<undefined>;
let oim: Server<any>;

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      open(ws: ServerWebSocket) {
        ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1, authentication: AUTH } }));
      },
      message(ws: ServerWebSocket, raw) {
        const msg = JSON.parse(String(raw));
        fakeReceived.push(msg);
        if (msg.op === 1) ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        if (msg.op === 6) {
          ws.send(
            JSON.stringify({
              op: 7,
              d: { requestType: msg.d.requestType, requestId: msg.d.requestId, requestStatus: { result: true, code: 100 } },
            }),
          );
        }
      },
    },
  });
  fakePort = fake.port!;

  const app = new Hono();
  app.get("/obs/instances/:id/ws", proxyRoute(4455, 10, "obsctl", async () => ({ container_name: "obs-x" }), undefined, true));
  oim = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch, websocket });
});

afterAll(() => {
  fake.stop(true);
  oim.stop(true);
});

beforeEach(() => {
  fakeReceived = [];
  secretsFail = false;
});

function connect() {
  const ticket = issueTicket({ userId: "user-1", scope: "obsctl", instanceId: "inst-1" });
  const ws = new WebSocket(`ws://127.0.0.1:${oim.port}/obs/instances/inst-1/ws?ticket=${ticket}`);
  const inbox: any[] = [];
  const waiters: ((m: any) => void)[] = [];
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    const w = waiters.shift();
    if (w) w(msg);
    else inbox.push(msg);
  };
  const closed = new Promise<number>((resolve) => (ws.onclose = (e) => resolve(e.code)));
  const next = () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise<any>((r) => waiters.push(r)));
  return { ws, next, closed };
}

test("scoped socket: Hello stripped, Identify authenticated, allowlist enforced", async () => {
  const { ws, next } = connect();

  const hello = await next();
  expect(hello.op).toBe(0);
  expect(hello.d.authentication).toBeUndefined();

  ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 1023 } }));
  expect((await next()).op).toBe(2);
  const sha = (s: string) => createHash("sha256").update(s).digest("base64");
  expect(fakeReceived[0]).toEqual({
    op: 1,
    d: { rpcVersion: 1, eventSubscriptions: 4, authentication: sha(sha(PASSWORD + AUTH.salt) + AUTH.challenge) },
  });

  ws.send(JSON.stringify({ op: 6, d: { requestType: "GetSceneList", requestId: "r1" } }));
  expect(await next()).toEqual({ op: 7, d: { requestType: "GetSceneList", requestId: "r1", requestStatus: { result: true, code: 100 } } });

  ws.send(JSON.stringify({ op: 6, d: { requestType: "StopStream", requestId: "r2" } }));
  expect(await next()).toEqual({
    op: 7,
    d: { requestType: "StopStream", requestId: "r2", requestStatus: { result: false, code: 204, comment: "request not allowed" } },
  });

  // A later allowed request round-trips, so the refused one would have arrived before it.
  ws.send(JSON.stringify({ op: 6, d: { requestType: "SetCurrentProgramScene", requestId: "r3", requestData: { sceneName: "A" } } }));
  expect((await next()).d.requestId).toBe("r3");
  expect(fakeReceived.map((m) => m.d.requestType ?? "identify")).toEqual(["identify", "GetSceneList", "SetCurrentProgramScene"]);

  ws.close();
});

test("scoped socket: password fetch fails -> 4502", async () => {
  secretsFail = true;
  const { closed } = connect();
  expect(await closed).toBe(4502);
});

test("scoped socket: a RequestBatch closes the client with 4403", async () => {
  const { ws, next, closed } = connect();
  await next();
  ws.send(JSON.stringify({ op: 8, d: { requestId: "b", requests: [{ requestType: "StopStream" }] } }));
  expect(await closed).toBe(4403);
  expect(fakeReceived).toEqual([]);
});
