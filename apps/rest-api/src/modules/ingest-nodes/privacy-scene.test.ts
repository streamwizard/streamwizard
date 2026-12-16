import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";

// POST /api/ingest-nodes/sessions/:id/privacy-scene (SWIRL-441) end to end
// through Hono: node key auth, the session row, real key decryption and a fake
// OBS node on loopback. Supabase is mocked at the query modules.

const NODE_A_KEY = `ingest-test-node-a-${randomBytes(8).toString("hex")}`;
const NODE_B_KEY = `ingest-test-node-b-${randomBytes(8).toString("hex")}`;
const NODE_A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const NODE_B = "bbbbbbbb-0000-4000-8000-0000000000b2";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const nodeByKeyHash = new Map([
  [hash(NODE_A_KEY), NODE_A],
  [hash(NODE_B_KEY), NODE_B],
]);

const USER = "0e0e0000-0000-4000-8000-0000000000c1";
const SESSION = "5e550000-0000-4000-8000-0000000000d1";
const SCENE = "0a1b2c3d-0000-4000-8000-0000000000e1";
const COMMAND_KEY = "node-command-key-that-must-never-leak-privacy";

// Dummy, not a real secret: only encrypts the fake command key above.
const prevEncKey = process.env.TOKEN_ENCRYPTION_KEY;
process.env.TOKEN_ENCRYPTION_KEY = "ab".repeat(32);

let session: { node_id: string; ended_at: string | null } | null;
let sessionReadFails: boolean;
let switcherConfig: { enabled: boolean } | null;
let instanceRunning: boolean;
let reports: string[];

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: "ws://ws.test" } }));
// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_e: unknown, context: string) => reports.push(context),
}));
const realNodeQueries = await import("@repo/supabase/queries/ingest/nodes");
mock.module("@repo/supabase/queries/ingest/nodes", () => ({
  ...realNodeQueries,
  lookupIngestNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  getIngestSessionStateForNode: async (_c: unknown, id: string, nodeId: string) => {
    if (sessionReadFails) throw new Error("connection refused");
    if (id !== SESSION || !session || session.node_id !== nodeId) return null;
    return { user_id: USER, key_id: "k", ended_at: session.ended_at, key_is_active: true };
  },
}));
const realSwitcher = await import("@repo/supabase/queries/irl/auto-switcher");
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realSwitcher,
  selectAutoSwitcherConfig: async () => ({ data: switcherConfig, error: null }),
}));
const realInstances = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realInstances,
  getRunningInstanceWithNodeUrl: async () => ({
    data: instanceRunning
      ? { id: "inst-a", node_id: "node-1", status: "running", apiUrl: `http://127.0.0.1:${node.port}/` }
      : null,
    error: null,
  }),
}));
const { encryptToken } = await import("@repo/supabase/crypto");
const enc = encryptToken(COMMAND_KEY);
const realKeys = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({
  ...realKeys,
  getNodeCommandKeyEncrypted: async () => ({ key_ciphertext: enc.ciphertext, key_iv: enc.iv, key_tag: enc.authTag }),
}));

const { ingestNodeRoutes } = await import("./routes");
const { nodeCall, resetObsTargets, runObsCommands } = await import("@/modules/auto-switcher/obs-command");

const app = new Hono();
app.route("/api/ingest-nodes", ingestNodeRoutes);

type NodeHandler = () => Response | Promise<Response>;
let nodeHandler: NodeHandler;
let nodeCalls: { auth: string | null; body: unknown }[];
let node: ReturnType<typeof Bun.serve>;
let logs: string[];
const realLog = console.log;
const realWarn = console.warn;

beforeAll(() => {
  node = Bun.serve({
    port: 0,
    async fetch(req) {
      nodeCalls.push({ auth: req.headers.get("authorization"), body: await req.json() });
      return nodeHandler();
    },
  });
});

afterAll(() => {
  node.stop(true);
  if (prevEncKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
  else process.env.TOKEN_ENCRYPTION_KEY = prevEncKey;
});

beforeEach(() => {
  session = { node_id: NODE_A, ended_at: null };
  sessionReadFails = false;
  switcherConfig = { enabled: true };
  instanceRunning = true;
  reports = [];
  nodeCalls = [];
  nodeHandler = () => Response.json({ results: [{ ok: true }] });
  nodeCall.deadlineMs = 7_000;
  resetObsTargets();
  logs = [];
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.warn = (...args: unknown[]) => logs.push(args.map(String).join(" "));
});

afterEach(() => {
  console.log = realLog;
  console.warn = realWarn;
});

const privacy = async (body: unknown = { scene_uuid: SCENE }, key = NODE_A_KEY, id = SESSION) => {
  const res = await app.request(`/api/ingest-nodes/sessions/${id}/privacy-scene`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return [res.status, await res.json()] as const;
};
const endedAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

const sets = () => nodeCalls.filter((c) => JSON.stringify(c.body).includes("SetCurrentProgramScene"));

describe("POST /sessions/:id/privacy-scene", () => {
  test("switches the session owner's OBS with one unguarded scene set", async () => {
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(sets()).toHaveLength(1);
    expect(sets()[0]!.auth).toBe(`Bearer ${COMMAND_KEY}`);
    const body = sets()[0]!.body as { commands: unknown; budget_ms: number };
    expect(body.commands).toEqual([{ request: "SetCurrentProgramScene", params: { sceneUuid: SCENE } }]);
    expect(body.budget_ms).toBeGreaterThan(0);
    expect(logs).toContain(`[ingest-nodes] privacy scene user=${USER} node=${NODE_A} outcome=ok`);
    expect(logs.join("\n")).not.toContain(COMMAND_KEY);
  });

  test("OBS already on the scene (the phone's own switch came first): ok, no second set", async () => {
    nodeHandler = () =>
      Response.json({ results: [{ ok: true, response: { sceneUuid: SCENE, sceneName: "Privacy" } }] });
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(nodeCalls).toHaveLength(1);
    expect(sets()).toHaveLength(0);
  });

  test("OBS on another scene: read first, then exactly one set", async () => {
    nodeHandler = () => Response.json({ results: [{ ok: true, response: { sceneUuid: SESSION, sceneName: "IRL" } }] });
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(nodeCalls.map((c) => (c.body as { commands: { request: string }[] }).commands[0]!.request)).toEqual([
      "GetCurrentProgramScene",
      "SetCurrentProgramScene",
    ]);
  });

  test("another node's session, an unknown one or a bad id is 404, without a node call", async () => {
    expect(await privacy(undefined, NODE_B_KEY)).toEqual([404, { error: "not_found" }]);
    session = null;
    expect(await privacy()).toEqual([404, { error: "not_found" }]);
    expect((await privacy(undefined, NODE_A_KEY, "not-a-uuid"))[0]).toBe(404);
    expect(nodeCalls).toHaveLength(0);
  });

  test("a session that ended 30 s ago still switches; 2 min ago is 404", async () => {
    session = { node_id: NODE_A, ended_at: endedAgo(30_000) };
    expect(await privacy()).toEqual([200, { ok: true }]);
    session = { node_id: NODE_A, ended_at: endedAgo(120_000) };
    expect(await privacy()).toEqual([404, { error: "not_found" }]);
    expect(sets()).toHaveLength(1);
  });

  test("works with the auto switcher off or without a config row", async () => {
    switcherConfig = { enabled: false };
    expect(await privacy()).toEqual([200, { ok: true }]);
    resetObsTargets();
    switcherConfig = null;
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(sets()).toHaveLength(2);
  });

  test("a target cached by a privacy call does not let a switcher command through for a disabled user", async () => {
    switcherConfig = { enabled: false };
    expect((await privacy())[0]).toBe(200);
    const set = [{ request: "SetCurrentProgramScene" as const, params: { sceneUuid: SCENE } }];
    expect(await runObsCommands(USER, set)).toEqual({ ok: false, error: "not_enabled" });
    expect(sets()).toHaveLength(1);
    // Once the switcher is on, the same cached target serves it.
    switcherConfig = { enabled: true };
    expect((await runObsCommands(USER, set)).ok).toBe(true);
  });

  test("a bad body is 400: missing, extra field, upper case or non-uuid scene", async () => {
    for (const body of [
      null,
      {},
      { scene_uuid: SCENE, extra: 1 },
      { scene_uuid: SCENE.toUpperCase() },
      { scene_uuid: "Privacy" },
    ]) {
      expect((await privacy(body))[0]).toBe(400);
    }
    expect(nodeCalls).toHaveLength(0);
  });

  test("final failures are 4xx: no running OBS 409, a scene OBS doesn't know 422", async () => {
    instanceRunning = false;
    expect(await privacy()).toEqual([409, { error: "obs_not_running" }]);
    instanceRunning = true;
    nodeHandler = () => Response.json({ results: [{ ok: false, error: "No source was found", code: 600 }] });
    expect(await privacy()).toEqual([422, { error: "unknown_scene" }]);
  });

  test("retryable failures are 5xx", async () => {
    const statusFor = async (handler: NodeHandler) => {
      nodeHandler = handler;
      resetObsTargets();
      return privacy();
    };
    expect(await statusFor(() => new Response("", { status: 502 }))).toEqual([502, { error: "obs_unreachable" }]);
    expect(await statusFor(() => new Response("", { status: 401 }))).toEqual([502, { error: "node_error" }]);
    expect(await statusFor(() => new Response("", { status: 504 }))).toEqual([503, { error: "node_busy" }]);
    expect(await statusFor(() => Response.json({ results: [{ ok: false, error: "timeout" }] }))).toEqual([
      504,
      { error: "obs_timeout" },
    ]);
    expect(await statusFor(() => Response.json({ results: [{ ok: false, error: "boom", code: 207 }] }))).toEqual([
      502,
      { error: "node_error" },
    ]);
    nodeCall.deadlineMs = 50;
    expect(
      await statusFor(() => new Promise((r) => setTimeout(() => r(Response.json({ results: [{ ok: true }] })), 500))),
    ).toEqual([504, { error: "node_timeout" }]);
  });

  test("a failed session read is a 500 the node retries, reported", async () => {
    sessionReadFails = true;
    expect(await privacy()).toEqual([500, { error: "failed" }]);
    expect(reports).toEqual(["ingest-nodes.privacy-scene"]);
    expect(logs).toContain(`[ingest-nodes] privacy scene user=- node=${NODE_A} outcome=failed`);
  });
});
