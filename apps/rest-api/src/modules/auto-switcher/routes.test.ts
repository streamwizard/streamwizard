import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { AutoSwitcherDecision } from "@repo/metrics";
import { COMMAND_CASES } from "@repo/obs-node-contract/cases/command";
import { obsCommandBodySchema } from "@repo/obs-node-contract/command";
import type { AutoSwitcherConfigRow, AutoSwitcherOutageRow } from "@repo/supabase/queries/irl/auto-switcher";

// /internal/auto-switcher end to end through Hono: real service tokens, real
// key decryption, a fake node on loopback. Supabase is mocked at the query
// modules.

const USER = "4f1b6a52-6a43-4b8e-9d0e-0000000000a1";
const OTHER = "4f1b6a52-6a43-4b8e-9d0e-0000000000b1";
const COMMAND_KEY = "node-command-key-that-must-never-leak-0123456789";

// Dummy, not a real secret: only encrypts the fake command key above.
const prevEncKey = process.env.TOKEN_ENCRYPTION_KEY;
process.env.TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
const prevSigning = process.env.WS_SERVICE_SIGNING_JWK;

const configs = new Map<string, Partial<AutoSwitcherConfigRow>>();
const instances = new Map<string, { id: string; node_id: string; apiUrl: string }>();
let configReads = 0;
let clearCalls: { userId: string; now: Date }[] = [];
let clearResult: { user_id: string }[] = [];
const outages = new Map<string, AutoSwitcherOutageRow>();
let outageError: Error | null = null;

mock.module("@repo/supabase", () => ({ supabase: {} }));
const reported: string[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_e: unknown, context: string) => reported.push(context) }));
let decisionPoints: AutoSwitcherDecision[] = [];
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...realMetrics, trackAutoSwitcherDecision: (d: AutoSwitcherDecision) => decisionPoints.push(d) }));
const realSwitcher = await import("@repo/supabase/queries/irl/auto-switcher");
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realSwitcher,
  selectEnabledAutoSwitcherConfigs: async () => ({ data: [...configs.values()].filter((c) => c.enabled), error: null }),
  selectAutoSwitcherConfig: async (_c: unknown, userId: string) => {
    configReads++;
    return { data: configs.get(userId) ?? null, error: null };
  },
  clearExpiredSceneOverride: async (_c: unknown, userId: string, now: Date) => {
    clearCalls.push({ userId, now });
    return { data: clearResult, error: null };
  },
  selectAutoSwitcherOutages: async (_c: unknown, userId?: string) => {
    if (outageError) throw outageError;
    return { data: [...outages.values()].filter((o) => !userId || o.user_id === userId), error: null };
  },
  upsertAutoSwitcherOutage: async (_c: unknown, row: AutoSwitcherOutageRow) => {
    if (!outageError) outages.set(row.user_id, row);
    return { error: outageError };
  },
  deleteAutoSwitcherOutage: async (_c: unknown, userId: string) => {
    if (!outageError) outages.delete(userId);
    return { error: outageError };
  },
}));
const realInstances = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realInstances,
  getRunningInstanceWithNodeUrl: async (_c: unknown, userId: string) => {
    const i = instances.get(userId);
    return { data: i ? { id: i.id, node_id: i.node_id, status: "running", apiUrl: i.apiUrl } : null, error: null };
  },
}));
const { encryptToken } = await import("@repo/supabase/crypto");
const enc = encryptToken(COMMAND_KEY);
const realKeys = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({
  ...realKeys,
  getNodeCommandKeyEncrypted: async () => ({ key_ciphertext: enc.ciphertext, key_iv: enc.iv, key_tag: enc.authTag }),
}));

const { createAutoSwitcherRoutes } = await import("./routes");
const { nodeCall, resetEnabledUsers } = await import("./obs-command");
const { BUDGET_MARGIN_MS, resetInstanceCache } = await import("@repo/obs-command");
const { resetTransitions } = await import("./transitions");
const { resetSigningKey, signServiceToken, SERVICE_TOKEN_ISSUER } = await import("@repo/service-token");
const PRESET_SETTINGS_MOVE = (await import("@repo/schemas/auto-switcher/constants")).AUTO_SWITCHER_PRESET_SETTINGS.move;

type Pair = { signing: string; publicJwk: Record<string, unknown>; privateKey: CryptoKey };
async function makePair(svc: string): Promise<Pair> {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const pub = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(pub);
  return {
    signing: JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }),
    publicJwk: { ...pub, kid, alg: "EdDSA", svc },
    privateKey,
  };
}

let switcher: Pair;
let restApi: Pair;
let app: ReturnType<typeof createAutoSwitcherRoutes>;

async function tokenAs(pair: Pair, scope: "auto-switcher" | "broadcast" = "auto-switcher"): Promise<string> {
  process.env.WS_SERVICE_SIGNING_JWK = pair.signing;
  resetSigningKey();
  return signServiceToken(scope);
}

async function call(path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) {
  const token = init.token === undefined ? await tokenAs(switcher) : init.token;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, text: await res.text() };
}

// ── fake node ───────────────────────────────────────────────────────────────

type NodeHandler = (req: Request, instanceId: string) => Response | Promise<Response>;
let nodeHandler: NodeHandler;
let nodeCalls: { instanceId: string; auth: string | null; body: unknown }[] = [];
let node: ReturnType<typeof Bun.serve>;
let warnings: string[] = [];
const realWarn = console.warn;

beforeAll(async () => {
  switcher = await makePair("obs-auto-switcher");
  restApi = await makePair("rest-api");
  app = createAutoSwitcherRoutes({ keys: [switcher.publicJwk, restApi.publicJwk] as never });
  node = Bun.serve({
    port: 0,
    async fetch(req) {
      const instanceId = new URL(req.url).pathname.split("/")[3]!;
      nodeCalls.push({ instanceId, auth: req.headers.get("authorization"), body: await req.json() });
      return nodeHandler(req, instanceId);
    },
  });
});

afterAll(() => {
  node.stop(true);
  if (prevEncKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
  else process.env.TOKEN_ENCRYPTION_KEY = prevEncKey;
  if (prevSigning === undefined) delete process.env.WS_SERVICE_SIGNING_JWK;
  else process.env.WS_SERVICE_SIGNING_JWK = prevSigning;
  resetSigningKey();
});

const config = (userId: string, over: Partial<AutoSwitcherConfigRow> = {}): Partial<AutoSwitcherConfigRow> => ({
  user_id: userId,
  enabled: true,
  scene_model: "three",
  scene_live_uuid: "live-1",
  scene_live_name: "Live",
  scene_degraded_uuid: "low-1",
  scene_degraded_name: "Low",
  scene_offline_uuid: "off-1",
  scene_offline_name: "BRB",
  preset: "move",
  custom_settings: null,
  live_scenes: [{ uuid: "live-1", name: "Live" }],
  pinned_stream_key_id: null,
  override_scene_uuid: null,
  override_scene_name: null,
  override_expires_at: null,
  warning_source_enabled: false,
  warning_source_uuid: null,
  warning_source_name: null,
  auto_stop_enabled: false,
  auto_stop_minutes: 10,
  log_events_enabled: true,
  chat_notices_enabled: true,
  chat_template_degraded: "secret-ish template text",
  updated_at: "2026-12-15T12:00:00Z",
  ...over,
});

beforeEach(() => {
  configs.clear();
  instances.clear();
  configs.set(USER, config(USER));
  instances.set(USER, { id: "inst-a", node_id: "node-1", apiUrl: `http://127.0.0.1:${node.port}/` });
  nodeCalls = [];
  nodeHandler = () => Response.json({ results: [{ ok: true, response: { sceneUuid: "live-1" } }] });
  clearCalls = [];
  clearResult = [];
  outages.clear();
  outageError = null;
  reported.length = 0;
  nodeCall.deadlineMs = 7_000;
  resetEnabledUsers();
  resetInstanceCache();
  resetTransitions();
  warnings = [];
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
});

afterEach(() => {
  console.warn = realWarn;
});

// ── auth ────────────────────────────────────────────────────────────────────

describe("auth", () => {
  test("no token, a bad token or another scheme is refused", async () => {
    expect((await call("/configs", { token: null })).status).toBe(401);
    expect((await call("/configs", { token: "not-a-jwt" })).status).toBe(401);
    const res = await app.request("/configs", { headers: { authorization: "Basic abc" } });
    expect(res.status).toBe(401);
  });

  test("a valid token of another service is refused", async () => {
    expect((await call("/configs", { token: await tokenAs(restApi) })).status).toBe(401);
  });

  test("a switcher token for ws-server (other scope and audience) is refused", async () => {
    expect((await call("/configs", { token: await tokenAs(switcher, "broadcast") })).status).toBe(401);
  });

  test("an expired token is refused", async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ scope: "auto-switcher" })
      .setProtectedHeader({ alg: "EdDSA", kid: switcher.publicJwk.kid as string })
      .setIssuer(SERVICE_TOKEN_ISSUER)
      .setAudience("rest-api")
      .setSubject("obs-auto-switcher")
      .setIssuedAt(now - 120)
      .setExpirationTime(now - 60)
      .setJti("j")
      .sign(switcher.privateKey);
    expect((await call("/configs", { token: expired })).status).toBe(401);
  });

  test("every route sits behind the token", async () => {
    for (const [path, body] of [
      [`/configs/${USER}`, undefined],
      [`/users/${USER}/obs-command`, { commands: [{ request: "StopStream" }] }],
      [`/users/${USER}/transitions`, {}],
      [`/users/${USER}/hold/clear`, {}],
      [`/users/${USER}/decisions`, { at: Date.now(), outcome: "failed", reason: "x" }],
    ] as const) {
      expect((await call(path, { body, token: null })).status).toBe(401);
    }
    expect((await call(`/users/${USER}/outage`, { method: "PUT", body: { outage: null }, token: null })).status).toBe(401);
    expect(nodeCalls).toHaveLength(0);
  });

  test("without service keys the routes don't exist", async () => {
    const off = createAutoSwitcherRoutes(undefined);
    expect((await off.request("/configs", { headers: { authorization: `Bearer ${await tokenAs(switcher)}` } })).status).toBe(404);
  });
});

// ── configs ─────────────────────────────────────────────────────────────────

describe("configs", () => {
  test("lists enabled configs with resolved settings and nothing else", async () => {
    configs.set(OTHER, config(OTHER, { enabled: false }));
    const res = await call("/configs");
    expect(res.status).toBe(200);
    const body = JSON.parse(res.text) as { configs: Record<string, unknown>[] };
    expect(body.configs).toHaveLength(1);
    expect(body.configs[0]).toEqual({
      user_id: USER,
      live_scenes: [{ uuid: "live-1", name: "Live" }],
      low_scene: { uuid: "low-1", name: "Low" },
      offline_scene: { uuid: "off-1", name: "BRB" },
      preset: "move",
      settings: PRESET_SETTINGS_MOVE,
      pinned_stream_key_id: null,
      hold: null,
      warning_source: null,
      auto_stop_minutes: null,
      outage: null,
      updated_at: "2026-12-15T12:00:00Z",
    });
    expect(res.text).not.toContain("template");
  });

  test("custom settings are resolved; 2-scene model has no low scene", async () => {
    configs.set(USER, config(USER, { preset: "custom", custom_settings: { min_fps: 25 }, scene_model: "two", auto_stop_enabled: true }));
    const body = JSON.parse((await call(`/configs/${USER}`)).text);
    expect(body.settings).toEqual({ ...PRESET_SETTINGS_MOVE, min_fps: 25 });
    expect(body.low_scene).toBeNull();
    expect(body.auto_stop_minutes).toBe(10);
  });

  test("one user: 404 when the switcher is off or there is no row, 400 for a bad id", async () => {
    configs.set(OTHER, config(OTHER, { enabled: false }));
    expect((await call(`/configs/${OTHER}`)).status).toBe(404);
    expect((await call(`/configs/4f1b6a52-6a43-4b8e-9d0e-0000000000c1`)).status).toBe(404);
    expect((await call(`/configs/not-a-uuid`)).status).toBe(400);
  });
});

// ── outage ──────────────────────────────────────────────────────────────────

describe("outage", () => {
  const since = Date.parse("2026-12-15T12:00:00.250Z");
  const put = (body: unknown, user = USER) => call(`/users/${user}/outage`, { method: "PUT", body });

  test("is stored, comes back in the configs, and is gone when it is over", async () => {
    configs.set(OTHER, config(OTHER));
    expect((await put({ outage: { since, camera: "key-1" } })).status).toBe(204);
    const list = JSON.parse((await call("/configs")).text).configs as { user_id: string; outage: unknown }[];
    expect(list.map((c) => [c.user_id, c.outage])).toEqual([
      [USER, { since, camera: "key-1" }],
      [OTHER, null],
    ]);
    expect(JSON.parse((await call(`/configs/${USER}`)).text).outage).toEqual({ since, camera: "key-1" });
    expect((await put({ outage: null })).status).toBe(204);
    expect(JSON.parse((await call(`/configs/${USER}`)).text).outage).toBeNull();
  });

  test("a store that can't be read costs nobody their config", async () => {
    outageError = new Error("no such table");
    expect(JSON.parse((await call("/configs")).text).configs).toHaveLength(1);
    expect((await call(`/configs/${USER}`)).status).toBe(200);
    expect(reported).toEqual(["auto-switcher.outages", "auto-switcher.outages"]);
    // A write that failed is not answered as done: the switcher tries again.
    expect((await put({ outage: null })).status).toBe(500);
  });

  test("only the contract is taken", async () => {
    for (const body of [{}, { outage: { since } }, { outage: { since: "now", camera: "k" } }, { outage: { since, camera: "" } }]) {
      expect((await put(body)).status).toBe(400);
    }
    expect((await put({ outage: null }, "not-a-uuid")).status).toBe(400);
    expect(outages.size).toBe(0);
  });
});

// ── obs-command ─────────────────────────────────────────────────────────────

describe("obs-command", () => {
  const cmd = (body: unknown) => call(`/users/${USER}/obs-command`, { body });
  const setScene = { commands: [{ request: "SetCurrentProgramScene", params: { sceneUuid: "low-1" } }] };

  test("runs the batch on the user's own instance with the node key", async () => {
    const res = await cmd(setScene);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ results: [{ ok: true, response: { sceneUuid: "live-1" } }] });
    expect(nodeCalls).toEqual([
      { instanceId: "inst-a", auth: `Bearer ${COMMAND_KEY}`, body: { ...setScene, budget_ms: expect.any(Number) } },
    ]);
  });

  test("once a batch went through, the next ones don't read the config again", async () => {
    configReads = 0;
    await cmd(setScene);
    await cmd(setScene);
    expect([nodeCalls.length, configReads]).toEqual([2, 1]);
  });

  test("the instance comes from the user, never from the body", async () => {
    instances.set(OTHER, { id: "inst-b", node_id: "node-1", apiUrl: `http://127.0.0.1:${node.port}` });
    expect((await cmd({ ...setScene, instanceId: "inst-b" })).status).toBe(400);
    expect((await cmd({ commands: [{ ...setScene.commands[0], instanceId: "inst-b" }] })).status).toBe(400);
    expect(nodeCalls).toHaveLength(0);
  });

  test("only the allowlisted commands with their own params", async () => {
    for (const commands of [
      [{ request: "GetInputSettings", params: { inputName: "x" } }],
      [{ request: "SetInputSettings" }],
      [{ request: "StopStream", params: { anything: 1 } }],
      [{ request: "SetCurrentProgramScene", params: { sceneName: "x" } }],
      [],
      Array.from({ length: 9 }, () => ({ request: "GetStreamStatus" })),
    ]) {
      expect((await cmd({ commands })).status).toBe(400);
    }
    expect(nodeCalls).toHaveLength(0);
  });

  test("a scene set may carry the node's guard; only canonical UUIDs, only on a scene set", async () => {
    const uuid = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const guarded = { commands: [{ ...setScene.commands[0], only_if_scene_in: [uuid] }] };
    expect((await cmd(guarded)).status).toBe(200);
    expect(nodeCalls.map((c) => c.body)).toEqual([{ ...guarded, budget_ms: expect.any(Number) }]);
    // The node's rule, not z.uuid(): no version or variant check.
    const anyHex = { commands: [{ ...setScene.commands[0], only_if_scene_in: ["abcdef01-2345-0789-0bcd-ef0123456789"] }] };
    expect((await cmd(anyHex)).status).toBe(200);
    nodeCalls = nodeCalls.slice(0, 1);
    for (const commands of [
      [{ ...setScene.commands[0], only_if_scene_in: ["live-1"] }],
      [{ ...setScene.commands[0], only_if_scene_in: [uuid.toUpperCase()] }],
      [{ ...setScene.commands[0], only_if_scene_in: [] }],
      [{ ...setScene.commands[0], only_if_scene_in: Array.from({ length: 26 }, () => uuid) }],
      [{ request: "GetCurrentProgramScene", only_if_scene_in: [uuid] }],
    ]) {
      expect((await cmd({ commands })).status).toBe(400);
    }
    expect(nodeCalls).toHaveLength(1);
  });

  test.each(COMMAND_CASES)("the node's case: $name", async ({ body, results }) => {
    nodeHandler = () => Response.json({ results });
    const res = await cmd({ commands: body.commands });
    expect([res.status, JSON.parse(res.text)]).toEqual([200, { results }]);
    // The node reads everything we send: nothing is dropped by its schema.
    const sent = nodeCalls.at(-1)!.body as object;
    expect(sent).toEqual({ commands: body.commands, budget_ms: expect.any(Number) });
    expect(obsCommandBodySchema.parse(sent)).toEqual(sent as never);
  });

  test("passes on a guard refusal with the scene OBS shows, and the node's other results", async () => {
    const results = [
      { ok: false, error: "scene_guard", current_scene: { uuid: "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", name: "Chat" } },
      { ok: false, error: "scene_guard", current_scene: { uuid: null, name: null } },
      { ok: false, error: "timeout" },
      { ok: false, error: "skipped" },
    ];
    nodeHandler = () => Response.json({ results });
    const res = await cmd({ commands: Array.from({ length: 4 }, () => setScene.commands[0]) });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ results });
  });

  test("passes on OBS's own error code per command", async () => {
    nodeHandler = () => Response.json({ results: [{ ok: false, error: "No source was found", code: 600 }] });
    const res = await cmd(setScene);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ results: [{ ok: false, error: "No source was found", code: 600 }] });
  });

  test("not enabled is 404, no running instance is 409, both without a node call", async () => {
    instances.clear();
    expect([(await cmd(setScene)).status, (await cmd(setScene)).text]).toEqual([409, '{"error":"obs_not_running"}']);
    configs.set(USER, config(USER, { enabled: false }));
    expect([(await cmd(setScene)).status, (await cmd(setScene)).text]).toEqual([404, '{"error":"not_enabled"}']);
    expect(nodeCalls).toHaveLength(0);
  });

  test("the node's 409 and 502 stay apart; other failures are node_error", async () => {
    const statusFor = async (status: number) => {
      nodeHandler = () => Response.json({ error: `node said ${COMMAND_KEY}` }, { status });
      const res = await cmd(setScene);
      return [res.status, JSON.parse(res.text).error];
    };
    expect(await statusFor(409)).toEqual([409, "obs_not_running"]);
    expect(await statusFor(502)).toEqual([502, "obs_unreachable"]);
    expect(await statusFor(504)).toEqual([503, "node_busy"]);
    expect(await statusFor(400)).toEqual([502, "request_not_allowed"]);
    expect(await statusFor(401)).toEqual([502, "node_error"]);
    expect(await statusFor(500)).toEqual([502, "node_error"]);
    nodeHandler = () => new Response("not json");
    expect((await cmd(setScene)).status).toBe(502);
  });

  test("OBS that isn't running is no error and no warning, a node that can't reach it is both", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const seen: unknown[] = [];
    const outer = new Hono<{ Variables: { expectedAnswer?: boolean } }>();
    outer.use("*", async (c, next) => {
      await next();
      seen.push([c.res.status, c.get("expectedAnswer") === true]);
    });
    outer.route("/", app);
    const token = await tokenAs(switcher);
    const send = () =>
      outer.request(`/users/${USER}/obs-command`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(setScene),
      });
    try {
      nodeHandler = () => Response.json({ error: "stopped" }, { status: 409 });
      await send();
      expect(warn).not.toHaveBeenCalled();
      nodeHandler = () => Response.json({ error: "no OBS" }, { status: 502 });
      await send();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
    expect(seen).toEqual([[409, true], [502, false]]);
  });

  const slow = (ms: number, res: () => Response) => new Promise<Response>((r) => setTimeout(() => r(res()), ms));
  const ok = () => Response.json({ results: [{ ok: true }] });
  /** Caches inst-a (a good call), then moves the user to inst-new; inst-a answers with `first`. */
  async function cachedThenMoved(first: () => Response | Promise<Response>) {
    nodeHandler = ok;
    await cmd(setScene);
    instances.set(USER, { id: "inst-new", node_id: "node-1", apiUrl: `http://127.0.0.1:${node.port}` });
    nodeHandler = (_req, id) => (id === "inst-a" ? first() : ok());
    nodeCalls = [];
  }

  test("a node that doesn't answer in time is 504, and the batch is never sent again", async () => {
    nodeCall.deadlineMs = 50;
    await cachedThenMoved(() => slow(300, ok));
    const res = await cmd(setScene);
    expect([res.status, JSON.parse(res.text).error]).toEqual([504, "node_timeout"]);
    expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-a"]);
  });

  test("after a 409 the batch goes once to the user's new instance", async () => {
    await cachedThenMoved(() => Response.json({ error: "gone" }, { status: 409 }));
    const res = await cmd(setScene);
    expect(res.status).toBe(200);
    expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-a", "inst-new"]);
  });

  test("the resend runs inside the first send's deadline", async () => {
    await cachedThenMoved(() => slow(100, () => Response.json({ error: "gone" }, { status: 409 })));
    nodeHandler = (_req, id) =>
      id === "inst-a" ? slow(100, () => Response.json({ error: "gone" }, { status: 409 })) : slow(100, ok);
    nodeCall.deadlineMs = 150;
    const res = await cmd(setScene);
    expect([res.status, JSON.parse(res.text).error]).toEqual([504, "node_timeout"]);
    expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-a", "inst-new"]);
  });

  test("no resend when the node may have run the batch", async () => {
    for (const first of [() => Response.json({ error: "boom" }, { status: 500 }), () => new Response("not json")]) {
      resetInstanceCache();
      instances.set(USER, { id: "inst-a", node_id: "node-1", apiUrl: `http://127.0.0.1:${node.port}` });
      await cachedThenMoved(first);
      expect((await cmd(setScene)).status).toBe(502);
      expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-a"]);
    }
  });

  test("the node gets what is left of the deadline as budget_ms, the resend less", async () => {
    setSystemTime(); // the real clock: another test file may leave a frozen one
    nodeCall.deadlineMs = 2_000;
    await cachedThenMoved(() => slow(300, () => Response.json({ error: "gone" }, { status: 409 })));
    expect((await cmd(setScene)).status).toBe(200);
    const budgets = nodeCalls.map((c) => (c.body as { budget_ms: number }).budget_ms);
    expect(budgets[0]).toBeLessThanOrEqual(2_000 - BUDGET_MARGIN_MS);
    expect(budgets[0]).toBeGreaterThan(1_500);
    expect(budgets[1]).toBeLessThanOrEqual(budgets[0]! - 250);
  });

  test("a node 504 (queue wait ran out, nothing ran) is resent to the user's new instance", async () => {
    await cachedThenMoved(() => Response.json({ error: "queue wait" }, { status: 504 }));
    const res = await cmd(setScene);
    expect(res.status).toBe(200);
    expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-a", "inst-new"]);
  });

  test("a refused connection is resent to the new instance", async () => {
    instances.set(USER, { id: "inst-a", node_id: "node-1", apiUrl: "http://127.0.0.1:1" });
    nodeHandler = ok;
    // First call: refused, and the user's instance is still inst-a: no resend.
    expect([(await cmd(setScene)).status, nodeCalls.length]).toEqual([502, 0]);
    // Cached again; the instance moves before the next call.
    await cmd(setScene);
    instances.set(USER, { id: "inst-new", node_id: "node-1", apiUrl: `http://127.0.0.1:${node.port}` });
    const res = await cmd(setScene);
    expect(res.status).toBe(200);
    expect(nodeCalls.map((c) => c.instanceId)).toEqual(["inst-new"]);
  });

  test("the node key never shows up in an answer or a log line", async () => {
    const texts: string[] = [];
    for (const status of [200, 409, 502, 500]) {
      nodeHandler = () => (status === 200 ? Response.json({ results: [{ ok: true }] }) : Response.json({ error: COMMAND_KEY }, { status }));
      texts.push((await cmd(setScene)).text);
    }
    nodeCall.deadlineMs = 20;
    nodeHandler = () => new Promise((r) => setTimeout(() => r(new Response("")), 200));
    texts.push((await cmd(setScene)).text);
    expect(warnings.length).toBeGreaterThan(0);
    for (const text of [...texts, ...warnings]) expect(text).not.toContain(COMMAND_KEY);
  });
});

// ── transitions ─────────────────────────────────────────────────────────────

describe("transitions", () => {
  const transition = (over: Record<string, unknown> = {}) => ({
    transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a11",
    at: 1_765_000_000_000,
    from_scene: "Live",
    to_scene: "Low",
    reason: "auto_fallback",
    detail: "bitrate low",
    session_id: null,
    label: null,
    chat_notice: null,
    metrics: null,
    ...over,
  });

  beforeEach(() => {
    // No event log or chat here (transitions.test.ts covers them), so the
    // config read is the one side effect to count.
    configs.set(USER, config(USER, { log_events_enabled: false, chat_notices_enabled: false }));
  });

  test("a concurrent pair with one id is recorded once", async () => {
    configReads = 0;
    const [a, b] = await Promise.all([
      call(`/users/${USER}/transitions`, { body: transition() }),
      call(`/users/${USER}/transitions`, { body: transition() }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([JSON.parse(a.text).duplicate, JSON.parse(b.text).duplicate].sort()).toEqual([false, true]);
    expect(configReads).toBe(1);
    const again = await call(`/users/${USER}/transitions`, { body: transition() });
    expect(JSON.parse(again.text)).toEqual({ duplicate: true });
  });

  test("a malformed transition is 400", async () => {
    for (const body of [transition({ transition_id: "" }), transition({ transition_id: "42" }), transition({ reason: "because" }), transition({ extra: 1 }), {}]) {
      expect((await call(`/users/${USER}/transitions`, { body })).status).toBe(400);
    }
    expect((await call(`/users/nope/transitions`, { body: transition() })).status).toBe(400);
  });
});

// ── decisions ───────────────────────────────────────────────────────────────

describe("decisions", () => {
  const decision = (over: Record<string, unknown> = {}) => ({
    at: Date.now() - 1000,
    outcome: "failed",
    from_scene: "Live",
    to_scene: "BRB",
    reason: "low_bitrate",
    detail: "guard said no",
    session_id: "s1",
    error: "timeout",
    ...over,
  });

  beforeEach(() => {
    decisionPoints = [];
  });

  test("204 and one point; detail and error redacted", async () => {
    const res = await call(`/users/${USER}/decisions`, {
      body: decision({ detail: "srt://x:1?passphrase=p4ssw0rd-long", error: "Bearer eyJhbGciOi.eyJzdWIi.sig from 192.168.1.2" }),
    });
    expect(res.status).toBe(204);
    expect(decisionPoints).toEqual([
      {
        userId: USER,
        at: expect.any(Number),
        outcome: "failed",
        reason: "low_bitrate",
        fromScene: "Live",
        toScene: "BRB",
        detail: "<redacted>",
        error: "<redacted> from <ip>",
        sessionId: "s1",
      },
    ]);
  });

  test("optional texts may be null or left out", async () => {
    const res = await call(`/users/${USER}/decisions`, { body: { at: Date.now(), outcome: "dry_run", reason: "cooldown", detail: null } });
    expect(res.status).toBe(204);
    expect(decisionPoints[0]).toMatchObject({ outcome: "dry_run", detail: null, error: null });
  });

  test("a bad body or user id is 400 and writes nothing", async () => {
    const long = "x".repeat(201);
    for (const body of [
      decision({ outcome: "switched" }),
      decision({ outcome: "maybe" }),
      decision({ reason: "" }),
      decision({ reason: long }),
      decision({ reason: "x".repeat(41) }),
      decision({ reason: "Low Bitrate" }),
      decision({ reason: "low-bitrate" }),
      decision({ at: 5 }),
      decision({ at: Date.now() + 25 * 60 * 60_000 }),
      decision({ at: Date.now() - 25 * 60 * 60_000 }),
      decision({ detail: long }),
      decision({ error: long }),
      decision({ from_scene: long }),
      decision({ at: "now" }),
      decision({ extra: 1 }),
      {},
    ]) {
      expect((await call(`/users/${USER}/decisions`, { body })).status).toBe(400);
    }
    expect((await call(`/users/nope/decisions`, { body: decision() })).status).toBe(400);
    expect(decisionPoints).toEqual([]);
  });

  test("another service's token is refused", async () => {
    expect((await call(`/users/${USER}/decisions`, { body: decision(), token: await tokenAs(restApi) })).status).toBe(401);
    expect((await call(`/users/${USER}/decisions`, { body: decision(), token: await tokenAs(switcher, "broadcast") })).status).toBe(401);
    expect(decisionPoints).toEqual([]);
  });
});

// ── hold/clear ──────────────────────────────────────────────────────────────

describe("hold/clear", () => {
  test("asks to clear only an expired hold, as of now", async () => {
    const before = Date.now();
    const res = await call(`/users/${USER}/hold/clear`, { body: {} });
    expect(JSON.parse(res.text)).toEqual({ cleared: false });
    expect(clearCalls).toHaveLength(1);
    expect(clearCalls[0]!.userId).toBe(USER);
    expect(clearCalls[0]!.now.getTime()).toBeGreaterThanOrEqual(before);

    clearResult = [{ user_id: USER }];
    expect(JSON.parse((await call(`/users/${USER}/hold/clear`, { body: {} })).text)).toEqual({ cleared: true });
  });
});
