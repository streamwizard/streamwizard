import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { Hono } from "hono";

// POST /api/ingest-nodes/sessions/:id/privacy-scene, from the node's request to
// a stand-in for the OBS node on loopback. Only the queries are mocked: the real
// @repo/obs-command finds the user's OBS and sends the commands.

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: undefined } }));

const nodeQueries = await import("@repo/supabase/queries/ingest/nodes");
const sessionQueries = await import("@repo/supabase/queries/ingest/node-sessions");
const instanceQueries = await import("@repo/supabase/queries/obs-nodes/instances");
const nodeKeyQueries = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
const switcherQueries = await import("@repo/supabase/queries/irl/auto-switcher");
const sentry = await import("@repo/sentry");
const { encryptToken } = await import("@repo/supabase/crypto");
const { resetInstanceCache } = await import("@repo/obs-command");
const { privacyCall } = await import("./privacy-scene");
const { ingestNodeRoutes } = await import("./routes");

const NODE = "aaaaaaaa-0000-4000-8000-0000000000a1";
const NODE_KEY = `privacy-node-${randomBytes(8).toString("hex")}`;
const USER = "0e0e0000-0000-4000-8000-0000000000c1";
const SESSION = "5e550000-0000-4000-8000-0000000000d1";
const SCENE = "0a1b2c3d-0000-4000-8000-0000000000e1";
const OTHER_SCENE = "0a1b2c3d-0000-4000-8000-0000000000e2";
const COMMAND_KEY = "command-key-of-the-obs-node";

const spies = {
  nodeByKey: spyOn(nodeQueries, "lookupIngestNodeByApiKeyHash"),
  session: spyOn(sessionQueries, "getIngestSessionStateForNode"),
  instance: spyOn(instanceQueries, "getRunningInstanceWithNodeUrl"),
  commandKey: spyOn(nodeKeyQueries, "getNodeCommandKeyEncrypted"),
  switcher: spyOn(switcherQueries, "selectAutoSwitcherConfig"),
  report: spyOn(sentry, "reportError"),
  log: spyOn(console, "log"),
  warn: spyOn(console, "warn"),
};

const app = new Hono();
app.route("/api/ingest-nodes", ingestNodeRoutes);

type Command = { request: string; params?: unknown };
/** What the OBS node was asked, and what it answers. */
let asked: { auth: string | null; body: { commands: Command[]; budget_ms: number } }[];
let answer: (command: Command) => Response | Promise<Response>;
let obsNode: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  obsNode = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { commands: Command[]; budget_ms: number };
      asked.push({ auth: req.headers.get("authorization"), body });
      return answer(body.commands[0]!);
    },
  });
});
afterAll(() => {
  obsNode.stop(true);
  for (const spy of Object.values(spies)) spy.mockRestore();
});

const results = (result: object) => Response.json({ results: [result] });

beforeEach(() => {
  resetInstanceCache();
  privacyCall.deadlineMs = 7_000;
  asked = [];
  answer = ({ request }) =>
    results({ ok: true, ...(request === "GetCurrentProgramScene" ? { response: { sceneUuid: OTHER_SCENE, sceneName: "IRL" } } : {}) });
  const key = encryptToken(COMMAND_KEY);
  spies.nodeByKey.mockReset().mockResolvedValue(NODE);
  spies.session.mockReset().mockResolvedValue({ user_id: USER, ended_at: null });
  spies.instance.mockReset().mockImplementation(
    async () => ({ data: { id: "instance-1", node_id: "obs-node-1", status: "running", apiUrl: `http://127.0.0.1:${obsNode.port}/` }, error: null }) as never,
  );
  spies.commandKey.mockReset().mockResolvedValue({ key_ciphertext: key.ciphertext, key_iv: key.iv, key_tag: key.authTag } as never);
  spies.switcher.mockReset();
  spies.report.mockReset().mockReturnValue(undefined);
  spies.log.mockReset().mockReturnValue(undefined);
  spies.warn.mockReset().mockReturnValue(undefined);
});

const privacy = async (body: unknown = { scene_uuid: SCENE }, id = SESSION, key: string | null = NODE_KEY) => {
  const res = await app.request(`/api/ingest-nodes/sessions/${id}/privacy-scene`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  });
  return [res.status, await res.json().catch(() => null)] as const;
};
const requests = () => asked.map(({ body }) => body.commands[0]!.request);

describe("the owner's OBS", () => {
  test("is put on the scene, whatever scene it is on", async () => {
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(requests()).toEqual(["GetCurrentProgramScene", "SetCurrentProgramScene"]);
    expect(asked[1]!.auth).toBe(`Bearer ${COMMAND_KEY}`);
    expect(asked[1]!.body.commands).toEqual([{ request: "SetCurrentProgramScene", params: { sceneUuid: SCENE } }]);
    expect(asked[1]!.body.budget_ms).toBeGreaterThan(0);
    // The node of the session and the session's owner, nobody the node named.
    expect(spies.session.mock.calls[0]!.slice(1)).toEqual([SESSION, NODE]);
    expect(spies.instance.mock.calls[0]![1]).toBe(USER);
    expect(spies.log.mock.calls).toEqual([[`[ingest-nodes] privacy scene user=${USER} node=${NODE} outcome=ok`]]);
  });

  test("is left alone when it is on the scene already", async () => {
    answer = () => results({ ok: true, response: { sceneUuid: SCENE, sceneName: "Privacy" } });
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(requests()).toEqual(["GetCurrentProgramScene"]);
  });

  test("is switched too when it doesn't say which scene it is on", async () => {
    answer = ({ request }) => results(request === "GetCurrentProgramScene" ? { ok: false, error: "timeout" } : { ok: true });
    expect(await privacy()).toEqual([200, { ok: true }]);
    expect(requests()).toEqual(["GetCurrentProgramScene", "SetCurrentProgramScene"]);
  });

  test("doesn't need the auto switcher: nobody asks whether it is on", async () => {
    await privacy();
    expect(spies.switcher).not.toHaveBeenCalled();
  });
});

describe("whose session it is", () => {
  test("one that this node didn't open is a 404, and no OBS is asked", async () => {
    spies.session.mockResolvedValue(null);
    expect(await privacy()).toEqual([404, { error: "not_found" }]);
    expect((await privacy(undefined, "not-a-uuid"))[0]).toBe(404);
    expect(spies.instance).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  test("one that ended still counts for a minute", async () => {
    const endedAgo = (ms: number) => spies.session.mockResolvedValue({ user_id: USER, ended_at: new Date(Date.now() - ms).toISOString() });
    endedAgo(30_000);
    expect(await privacy()).toEqual([200, { ok: true }]);
    endedAgo(61_000);
    expect(await privacy()).toEqual([404, { error: "not_found" }]);
  });

  test("needs a node API key and a scene id", async () => {
    expect((await privacy(undefined, SESSION, null))[0]).toBe(401);
    for (const body of [null, {}, { scene_uuid: "Privacy" }, { scene_uuid: SCENE.toUpperCase() }]) {
      expect(await privacy(body)).toEqual([400, { error: "Invalid body" }]);
    }
    expect(spies.session).not.toHaveBeenCalled();
  });
});

describe("when it can't be done", () => {
  test("for good, the node gets a 4xx: no running OBS, or a scene OBS doesn't have", async () => {
    answer = ({ request }) => results(request === "SetCurrentProgramScene" ? { ok: false, error: "No source was found", code: 600 } : { ok: true });
    expect(await privacy()).toEqual([422, { error: "unknown_scene" }]);
    resetInstanceCache();
    spies.instance.mockResolvedValue({ data: null, error: null } as never);
    expect(await privacy()).toEqual([409, { error: "obs_not_running" }]);
  });

  const setAnswers = (result: object) => (command: Command) => results(command.request === "SetCurrentProgramScene" ? result : { ok: true });
  test.each<[string, typeof answer, number]>([
    ["obs_unreachable", () => new Response("", { status: 502 }), 502],
    ["node_error", () => new Response("", { status: 401 }), 502],
    ["node_error", () => new Response("", { status: 400 }), 502],
    ["node_busy", () => new Response("", { status: 504 }), 503],
    ["node_error", setAnswers({ ok: false, error: "boom", code: 207 }), 502],
    ["obs_timeout", setAnswers({ ok: false, error: "timeout" }), 504],
    ["node_busy", setAnswers({ ok: false, error: "skipped" }), 503],
  ])("for now, the node gets a 5xx and tries again: %s", async (error, nodeAnswers, status) => {
    answer = nodeAnswers;
    expect(await privacy()).toEqual([status, { error }]);
    expect(spies.report).not.toHaveBeenCalled();
  });

  test("in time, both commands together: 504 before the ingest node gives up", async () => {
    privacyCall.deadlineMs = 150;
    const started = performance.now();
    answer = async ({ request }) => {
      await Bun.sleep(request === "GetCurrentProgramScene" ? 100 : 1_000);
      return results({ ok: true });
    };
    expect(await privacy()).toEqual([504, { error: "node_timeout" }]);
    expect(performance.now() - started).toBeLessThan(800);
    expect(requests()).toEqual(["GetCurrentProgramScene", "SetCurrentProgramScene"]);
  });

  test("because the database didn't answer: 500, reported once while the node tries again", async () => {
    spies.session.mockRejectedValue(new Error("privacy: session read refused"));
    expect(await privacy()).toEqual([500, { error: "failed" }]);
    expect(await privacy()).toEqual([500, { error: "failed" }]);
    expect(spies.report.mock.calls as unknown[]).toEqual([
      [expect.any(Error), "ingest-nodes.privacy-scene", { nodeId: NODE, sessionId: SESSION, userId: undefined }],
    ]);
    expect(spies.log.mock.calls[0]).toEqual([`[ingest-nodes] privacy scene user=- node=${NODE} outcome=failed`]);
  });

  test("the OBS node's key stays out of the logs", async () => {
    answer = () => new Response("", { status: 401 });
    await privacy();
    const logged = JSON.stringify([...spies.log.mock.calls, ...spies.warn.mock.calls]);
    expect(logged).toContain("obs command HTTP 401");
    expect(logged).not.toContain(COMMAND_KEY);
  });
});
