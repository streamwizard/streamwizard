import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";

// POST /api/obs-plugin/sessions, /renew and /end, and the ingest node's
// GET /api/ingest-nodes/plugin-sessions/:session_id, against in-memory
// stand-ins for obs_plugin_instances, plugin_sessions, the plans and the
// output keys. The real token and crypto code runs, so the stored row and the
// node lookup are checked end to end.

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const PLUGIN_ENDPOINTS = [{ host: "192.168.1.20", port: 7001 }];
const PHONE_ENDPOINTS = [{ host: "192.168.1.20", port: 7000 }];
const NODE_A_KEY = `plugin-test-node-a-${randomBytes(8).toString("hex")}`;
const NODE_B_KEY = `plugin-test-node-b-${randomBytes(8).toString("hex")}`;
const NODE_A = "aaaaaaaa-0000-4000-8000-0000000000d1";
const NODE_B = "bbbbbbbb-0000-4000-8000-0000000000d2";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const nodeByKeyHash = new Map([
  [hash(NODE_A_KEY), NODE_A],
  [hash(NODE_B_KEY), NODE_B],
]);

const USER_A = "0e0e0000-0000-4000-8000-0000000000a1";
const USER_B = "0e0e0000-0000-4000-8000-0000000000b1";
const INSTANCE_A = "1a570000-0000-4000-8000-0000000000a1";
const INSTANCE_A2 = "1a570000-0000-4000-8000-0000000000a2";
const INSTANCE_B = "1a570000-0000-4000-8000-0000000000b1";
const FEED_A1 = "feed0000-0000-4000-8000-0000000000a1";
const FEED_A_OFF = "feed0000-0000-4000-8000-0000000000a0";
const FEED_A2 = "feed0000-0000-4000-8000-0000000000a2";
const FEED_A3 = "feed0000-0000-4000-8000-0000000000a3";
const FEED_B1 = "feed0000-0000-4000-8000-0000000000b1";

type Instance = {
  id: string;
  user_id: string;
  kind: string;
  name: string;
  token_hash: string;
  revoked_at: string | null;
  last_used_at: string | null;
  last_ip: string | null;
};
type Session = {
  wire_id: string;
  instance_id: string;
  user_id: string;
  secret_ciphertext: string;
  secret_iv: string;
  secret_tag: string;
  protocol_version: number;
  created_ip: string | null;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
  revoked_at: string | null;
  node_id: string | null;
  client_build: string | null;
};
type OutputKey = { id: string; label: string; user_id: string; output_key: string; is_active: boolean };

let instances: Map<string, Instance>;
let sessions: Map<string, Session>;
let planHolders: Set<string>;
let outputKeys: OutputKey[];
let names: Map<string, string>;
/** The plugin tokens of this test run, by instance id. Never printed. */
let tokens: Map<string, string>;
let instanceLookups: number;
/** Calls of the bulk token list (listActivePluginTokenHashes). */
let bulkLookups: number;
let bulkLookupFails: boolean;
let bulkLookupHangs: boolean;
let instanceLookupFails: boolean;
/** While true the plan read fails, as when the database can't be reached. */
let planReadFails: boolean;
let createError: string | null;
let takenWireIds: number;
let createLifetimes: number[];
let renewError: string | null;
/** Runs inside the stand-in for create_plugin_session, before its checks. */
let beforeInsert: (() => void) | null;
/** ingest_nodes rows with their region, as listLiveIngestNodes reads them. Empty: the env fallback. */
let nodeRows: LiveIngestNodeRow[];
/** The account's open phone sessions' nodes, newest first (listOpenLiveSessionNodeIds). */
let phoneNodeIds: Map<string, string[]>;
let phoneNodeReadFails: boolean;
/** reportError calls. */
let reports: { context: string; message: string; extra: Record<string, unknown> | undefined }[] = [];

/** What revoking an instance does in the database: the instance and its open sessions. */
function revokeInstance(id: string): void {
  const at = new Date().toISOString();
  instances.get(id)!.revoked_at = at;
  for (const s of sessions.values()) if (s.instance_id === id && !s.revoked_at && !s.ended_at) s.revoked_at = at;
}

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (error: unknown, context: string, extra?: Record<string, unknown>) => {
    reports.push({ context, message: error instanceof Error ? error.message : String(error), extra });
  },
}));
const testEnv = () => ({
  NODE_TOKEN_PUBLIC_JWKS: undefined,
  WS_SERVER_URL: undefined,
  LIVE_INGEST_ENDPOINTS: PHONE_ENDPOINTS,
  LIVE_LATENCY_MS: 2000,
  LIVE_SESSION_LIFETIME_S: 86400,
  LIVE_PLUGIN_INGEST_ENDPOINTS: PLUGIN_ENDPOINTS,
  LIVE_PLUGIN_LATENCY_MS: 300,
  LIVE_PLUGIN_SESSION_LIFETIME_S: 86400,
});
mock.module("@/env", () => ({ env: testEnv() }));
const realNodeQueries = await import("@repo/supabase/queries/ingest/nodes");
mock.module("@repo/supabase/queries/ingest/nodes", () => ({
  ...realNodeQueries,
  lookupIngestNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  getActiveOutputKeysForUser: async (_c: unknown, user: string) => ({
    data: outputKeys.filter((o) => o.user_id === user && o.is_active).map(({ id, label, output_key }) => ({ id, label, output_key })),
    error: null,
  }),
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  getUserActiveSubscriptionId: async (_c: unknown, user: string, product: string) =>
    product === "cloud_obs" && planHolders.has(user) ? `sub-${user}` : null,
  userHasActiveSubscription: async (_c: unknown, user: string, product: string) => {
    if (planReadFails) throw new Error("connection refused");
    return product === "cloud_obs" && planHolders.has(user);
  },
}));
const realUsers = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUsers,
  getUserNames: async (_c: unknown, ids: string[]) => new Map(ids.filter((id) => names.has(id)).map((id) => [id, names.get(id)!])),
}));
// The phone lookup, for the "own counters" test: it knows no session here.
const realLive = await import("@repo/supabase/queries/ingest/live-sessions");
mock.module("@repo/supabase/queries/ingest/live-sessions", () => ({
  ...realLive,
  getLiveSessionByWireId: async () => null,
  listOpenLiveSessionNodeIds: async (_c: unknown, user: string) => {
    if (phoneNodeReadFails) throw { code: "08006" };
    return phoneNodeIds.get(user) ?? [];
  },
}));
const realRegions = await import("@repo/supabase/queries/ingest/regions");
mock.module("@repo/supabase/queries/ingest/regions", () => ({
  ...realRegions,
  // The real filter and order over the in-memory rows.
  listLiveIngestNodes: async () => ({ data: realRegions.liveNodesFromRows(nodeRows), error: null }),
}));
const realPlugin = await import("@repo/supabase/queries/obs-plugin/plugin-sessions");
mock.module("@repo/supabase/queries/obs-plugin/plugin-sessions", () => ({
  ...realPlugin,
  getPluginInstanceByTokenHash: async (_c: unknown, tokenHash: string) => {
    instanceLookups++;
    if (instanceLookupFails) throw new Error("connection refused");
    const i = [...instances.values()].find((row) => row.token_hash === tokenHash);
    return i ? { id: i.id, user_id: i.user_id, kind: i.kind, name: i.name, revoked_at: i.revoked_at } : null;
  },
  listActivePluginTokenHashes: async () => {
    bulkLookups++;
    if (bulkLookupHangs) return new Promise(() => {});
    if (bulkLookupFails) throw new Error("connection refused");
    return [...instances.values()].filter((i) => !i.revoked_at).map((i) => ({ id: i.id, token_hash: i.token_hash }));
  },
  // What create_plugin_session does: refuse a revoked instance or another
  // token, revoke the instance's open sessions, note the use, insert.
  createPluginSession: async (
    _c: unknown,
    row: Pick<Session, "wire_id" | "instance_id" | "secret_ciphertext" | "secret_iv" | "secret_tag" | "protocol_version" | "created_ip" | "node_id" | "client_build"> & {
      token_hash: string;
      lifetime_s: number;
    },
  ) => {
    createLifetimes.push(row.lifetime_s);
    beforeInsert?.();
    if (createError) return { data: null, error: { code: createError } };
    if (takenWireIds > 0) {
      takenWireIds--;
      return { data: null, error: { code: "23505" } };
    }
    const instance = instances.get(row.instance_id);
    if (!instance || instance.token_hash !== row.token_hash || instance.revoked_at) return { data: null, error: null };
    for (const s of sessions.values()) {
      if (s.instance_id === instance.id && !s.revoked_at && !s.ended_at) s.revoked_at = new Date().toISOString();
    }
    instance.last_used_at = new Date().toISOString();
    instance.last_ip = row.created_ip;
    const { token_hash, lifetime_s, ...rest } = row;
    const created_at = new Date().toISOString().replace("Z", "+00:00");
    const expires_at = new Date(Date.now() + lifetime_s * 1000).toISOString().replace("Z", "+00:00");
    sessions.set(row.wire_id, { ...rest, user_id: instance.user_id, created_at, expires_at, ended_at: null, revoked_at: null });
    return { data: { wire_id: row.wire_id, expires_at }, error: null };
  },
  // What renew_plugin_session does: the instance's own open, unexpired
  // session of an instance that is not revoked gets now + lifetime.
  renewPluginSessionForInstance: async (_c: unknown, wireId: string, instanceId: string, lifetimeS: number) => {
    if (renewError) return { data: null, error: { code: renewError } };
    const s = sessions.get(wireId);
    const instance = s && instances.get(s.instance_id);
    if (!s || !instance || s.instance_id !== instanceId || instance.revoked_at || s.ended_at || s.revoked_at || Date.parse(s.expires_at) <= Date.now()) {
      return { data: null, error: null };
    }
    s.expires_at = new Date(Date.now() + lifetimeS * 1000).toISOString().replace("Z", "+00:00");
    return { data: { wire_id: s.wire_id, expires_at: s.expires_at }, error: null };
  },
  endPluginSessionForInstance: async (_c: unknown, wireId: string, instanceId: string) => {
    const s = sessions.get(wireId);
    if (!s || s.instance_id !== instanceId) return null;
    if (s.ended_at) return { endedNow: false };
    s.ended_at = new Date().toISOString();
    return { endedNow: true };
  },
  getPluginSessionByWireId: async (_c: unknown, wireId: string) => {
    const s = sessions.get(wireId);
    if (!s) return null;
    const { created_ip, ...row } = s;
    const instance = instances.get(s.instance_id);
    return { ...row, instance_revoked: !instance || instance.revoked_at !== null };
  },
}));

let app: Hono;
let resetPluginSessionLimits: () => void;
let resetPluginSessionLookupLimits: () => void;
let resetPluginFeedLimits: () => void;
let resetLiveSessionLookupLimits: () => void;
let newPluginToken: () => string;
let logged: string[] = [];
const consoleSpies: ReturnType<typeof spyOn>[] = [];

beforeAll(async () => {
  const { obsPluginRoutes } = await import("@/modules/obs-plugin/routes");
  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  const { createApiErrorHandler } = await import("@/middleware/error-handler");
  ({ resetPluginSessionLimits } = await import("./sessions"));
  ({ resetPluginFeedLimits } = await import("./feeds"));
  ({ resetPluginSessionLookupLimits } = await import("@/modules/ingest-nodes/plugin-sessions"));
  ({ resetLiveSessionLookupLimits } = await import("@/modules/ingest-nodes/live-sessions"));
  ({ newPluginToken } = await import("./token"));
  app = new Hono();
  app.onError(createApiErrorHandler());
  app.route("/api/obs-plugin", obsPluginRoutes);
  app.route("/api/ingest-nodes", ingestNodeRoutes);

  // Everything the code under test writes to the console, for the
  // "no secret in the logs" checks.
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    consoleSpies.push(
      spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a) ?? String(a))).join(" "));
      }),
    );
  }
});

afterAll(() => {
  for (const spy of consoleSpies) spy.mockRestore();
});

beforeEach(async () => {
  tokens = new Map([INSTANCE_A, INSTANCE_A2, INSTANCE_B].map((id) => [id, newPluginToken()]));
  const instance = (id: string, user_id: string, name: string): [string, Instance] => [
    id,
    { id, user_id, kind: "home", name, token_hash: hash(tokens.get(id)!), revoked_at: null, last_used_at: null, last_ip: null },
  ];
  instances = new Map([instance(INSTANCE_A, USER_A, "Studio PC"), instance(INSTANCE_A2, USER_A, "Laptop"), instance(INSTANCE_B, USER_B, "PC of B")]);
  sessions = new Map();
  planHolders = new Set([USER_A, USER_B]);
  names = new Map([
    [USER_A, "streamer_a"],
    [USER_B, "streamer_b"],
  ]);
  outputKeys = [
    { id: FEED_A1, label: "Main cam", user_id: USER_A, output_key: "out-a-1", is_active: true },
    { id: FEED_A_OFF, label: "Old", user_id: USER_A, output_key: "out-a-off", is_active: false },
    { id: FEED_A2, label: "Backpack", user_id: USER_A, output_key: "out-a-2", is_active: true },
    { id: FEED_B1, label: "B cam", user_id: USER_B, output_key: "out-b-1", is_active: true },
  ];
  instanceLookups = 0;
  bulkLookups = 0;
  bulkLookupFails = false;
  bulkLookupHangs = false;
  instanceLookupFails = false;
  planReadFails = false;
  createError = null;
  takenWireIds = 0;
  createLifetimes = [];
  renewError = null;
  beforeInsert = null;
  nodeRows = [];
  phoneNodeIds = new Map();
  phoneNodeReadFails = false;
  reports = [];
  logged = [];
  resetPluginSessionLimits();
  resetPluginFeedLimits();
  resetPluginSessionLookupLimits();
  resetLiveSessionLookupLimits();
  const { env } = await import("@/env");
  Object.assign(env as Record<string, unknown>, testEnv());
});

afterEach(() => {
  setSystemTime();
});

let ipCounter = 0;
/** A fresh client IP per call unless one is given, so the per-IP limit stays out of the way. */
const nextIp = () => `198.51.100.${(ipCounter++ % 250) + 1}`;

const tokenOf = (instanceId: string) => tokens.get(instanceId)!;
/** `auth` is a whole Authorization header value, or null for none. */
const post = (path: string, auth: string | null, ip = nextIp()) =>
  app.request(`/api/obs-plugin${path}`, {
    method: "POST",
    headers: { "cf-connecting-ip": ip, ...(auth !== null ? { Authorization: auth } : {}) },
  });
const create = (instanceId = INSTANCE_A, ip?: string) => post("/sessions", `Bearer ${tokenOf(instanceId)}`, ip);
const renew = (sessionId: string, instanceId = INSTANCE_A, ip?: string) =>
  post(`/sessions/${sessionId}/renew`, `Bearer ${tokenOf(instanceId)}`, ip);
const end = (sessionId: string, instanceId = INSTANCE_A, ip?: string) =>
  post(`/sessions/${sessionId}/end`, `Bearer ${tokenOf(instanceId)}`, ip);
const lookup = (sessionId: string, nodeKey = NODE_A_KEY) =>
  app.request(`/api/ingest-nodes/plugin-sessions/${sessionId}`, { headers: { Authorization: `Bearer ${nodeKey}` } });

type Created = {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  ingest: unknown;
  expires_at: string;
  expires_in: number;
  latency_ms: number;
  instance: { id: string; name: string };
  account: { display_name: string };
};
const createOk = async (instanceId = INSTANCE_A) => {
  const res = await create(instanceId);
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
};
const INVALID_TOKEN = { error: "Invalid plugin token" };
const NOT_FOUND = { error: "Session not found" };
const unknownId = (i: number) => `00000000${(i + 1).toString(16).padStart(8, "0")}`;

describe("POST /api/obs-plugin/sessions", () => {
  it("a valid token opens a session: wire id, 32-byte secret, ingest, expiry, latency, instance and account", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const res = await create(INSTANCE_A, "203.0.113.7");
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Created;
    expect(Object.keys(body).sort()).toEqual([
      "account",
      "expires_at",
      "expires_in",
      "ingest",
      "instance",
      "latency_ms",
      "protocol_version",
      "session_id",
      "session_secret",
    ]);
    expect(body.session_id).toMatch(/^[0-9a-f]{16}$/);
    expect(body.session_id).not.toBe("0000000000000000");
    expect(body.session_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(body.session_secret, "base64url")).toHaveLength(32);
    expect(body.protocol_version).toBe(1);
    expect(body.ingest).toEqual(PLUGIN_ENDPOINTS);
    expect(body.expires_at).toBe("2026-11-27T11:00:00.000Z");
    expect(body.expires_in).toBe(86400);
    expect(body.latency_ms).toBe(300);
    expect(body.instance).toEqual({ id: INSTANCE_A, name: "Studio PC" });
    expect(body.account).toEqual({ display_name: "streamer_a" });
    expect(createLifetimes).toEqual([86400]);

    const row = sessions.get(body.session_id)!;
    expect(row).toMatchObject({ instance_id: INSTANCE_A, user_id: USER_A, protocol_version: 1, created_ip: "203.0.113.7" });
    // Stored encrypted, never as plaintext.
    expect(JSON.stringify(row)).not.toContain(body.session_secret);
    const { decryptToken } = await import("@repo/supabase/crypto");
    expect(decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag)).toBe(body.session_secret);
    expect(instances.get(INSTANCE_A)).toMatchObject({ last_ip: "203.0.113.7", last_used_at: "2026-11-26T11:00:00.000Z" });
  });

  it("every call gives a new session and revokes the instance's previous one, not another instance's", async () => {
    const other = await createOk(INSTANCE_A2);
    const first = await createOk();
    const second = await createOk();
    const third = await createOk();
    expect(new Set([first.session_id, second.session_id, third.session_id, other.session_id]).size).toBe(4);
    expect(new Set([first.session_secret, second.session_secret, third.session_secret, other.session_secret]).size).toBe(4);
    expect(sessions.get(first.session_id)!.revoked_at).not.toBeNull();
    expect(sessions.get(second.session_id)!.revoked_at).not.toBeNull();
    expect(sessions.get(third.session_id)!.revoked_at).toBeNull();
    expect(sessions.get(other.session_id)!.revoked_at).toBeNull();
    // The node serves the newest one only.
    expect((await lookup(first.session_id)).status).toBe(404);
    expect((await lookup(third.session_id)).status).toBe(200);
  });

  it("uses the plugin settings, not the phone's", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const { env } = await import("@/env");
    Object.assign(env as Record<string, unknown>, { LIVE_PLUGIN_SESSION_LIFETIME_S: 600, LIVE_PLUGIN_LATENCY_MS: 450, LIVE_SESSION_LIFETIME_S: 7200, LIVE_LATENCY_MS: 4000 });
    const body = await createOk();
    expect(createLifetimes).toEqual([600]);
    expect(body.expires_at).toBe("2026-11-26T11:10:00.000Z");
    expect(body.expires_in).toBe(600);
    expect(body.latency_ms).toBe(450);
    expect(((await (await lookup(body.session_id)).json()) as { latency_ms: number }).latency_ms).toBe(450);
  });

  it("an account without a name gets an empty display name", async () => {
    names.delete(USER_A);
    expect((await createOk()).account).toEqual({ display_name: "" });
  });

  it("refuses an unknown token with 401", async () => {
    const res = await post("/sessions", `Bearer ${newPluginToken()}`);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(INVALID_TOKEN);
    expect(instanceLookups).toBe(1);
    expect(sessions.size).toBe(0);
  });

  it("refuses a revoked token with the same 401, and it stays refused", async () => {
    const before = await createOk();
    revokeInstance(INSTANCE_A);
    for (let i = 0; i < 2; i++) {
      const res = await create();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(INVALID_TOKEN);
    }
    expect(sessions.size).toBe(1);
    // Its session went with it: the node stops serving it.
    expect((await lookup(before.session_id)).status).toBe(404);
    // Another instance of the same account still works.
    await createOk(INSTANCE_A2);
  });

  it("revoking takes effect at the very next call: known tokens are still read", async () => {
    await createOk();
    await createOk();
    expect(instanceLookups).toBe(2);
    revokeInstance(INSTANCE_A);
    expect((await create()).status).toBe(401);
    expect(instanceLookups).toBe(3);
  });

  it("401 without a database read for a missing, malformed or wrong-scheme token", async () => {
    const token = tokenOf(INSTANCE_A);
    const bad = [
      null,
      "",
      token,
      `Basic ${token}`,
      `bearer ${token}`,
      `Bearer  ${token}`,
      `Bearer ${token}x`,
      `Bearer ${token.slice(0, -1)}`,
      `Bearer ${token.slice(5)}`,
      `Bearer swlx_${token.slice(5)}`,
      `Bearer ${token.slice(0, -1)}=`,
      `Bearer ${NODE_A_KEY}`,
    ];
    for (const auth of bad) {
      const res = await post("/sessions", auth);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(INVALID_TOKEN);
    }
    expect(instanceLookups).toBe(0);
    expect(sessions.size).toBe(0);
  });

  it("a dead token is read once per 5 seconds, not once per request", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const dead = `Bearer ${newPluginToken()}`;
    for (let i = 0; i < 5; i++) expect((await post("/sessions", dead)).status).toBe(401);
    expect((await post("/sessions/9f3c2a71e04b5d18/renew", dead)).status).toBe(401);
    expect(instanceLookups).toBe(1);
    setSystemTime(new Date("2026-11-26T11:00:05.100Z"));
    expect((await post("/sessions", dead)).status).toBe(401);
    expect(instanceLookups).toBe(2);
  });

  it("401 when the instance is revoked between the token check and the insert", async () => {
    beforeInsert = () => revokeInstance(INSTANCE_A);
    const res = await create();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(INVALID_TOKEN);
    expect(sessions.size).toBe(0);
  });

  it("401 when the instance gets another token between the check and the insert", async () => {
    beforeInsert = () => {
      instances.get(INSTANCE_A)!.token_hash = hash(newPluginToken());
    };
    expect((await create()).status).toBe(401);
    expect(sessions.size).toBe(0);
  });

  it("403 when the account has no access; the token stays good", async () => {
    planHolders.delete(USER_A);
    const res = await create();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This account has no access to StreamWizard Live" });
    expect(sessions.size).toBe(0);
    planHolders.add(USER_A);
    await createOk();
  });

  it("503 when no plugin ingest endpoint is configured, whatever the phone's setting", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_PLUGIN_INGEST_ENDPOINTS = [];
    const res = await create();
    expect(res.status).toBe(503);
    expect(sessions.size).toBe(0);
    // A dead token is still told so first.
    expect((await post("/sessions", `Bearer ${newPluginToken()}`)).status).toBe(401);
  });

  it("a failed token read is a 500, never a 401", async () => {
    instanceLookupFails = true;
    const res = await create();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error", requestId: null });
    instanceLookupFails = false;
    // And it did not mark the token dead.
    await createOk();
  });

  it("a failed plan read is a 500 on create, renew and the node lookup: never 'no access', never a miss", async () => {
    const created = await createOk();
    planReadFails = true;
    for (const res of [await create(INSTANCE_A2), await renew(created.session_id)]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Internal server error", requestId: null });
    }
    for (let i = 0; i < 5; i++) expect((await lookup(created.session_id)).status).toBe(500);
    planReadFails = false;
    // The failed lookups were not counted as misses, and nothing was lost.
    for (let i = 0; i < 60; i++) expect((await lookup(unknownId(i))).status).toBe(404);
    expect((await lookup(created.session_id)).status).toBe(200);
    expect((await renew(created.session_id)).status).toBe(200);
    expect(sessions.size).toBe(1);
  });

  it("retries a taken wire id", async () => {
    takenWireIds = 2;
    await createOk();
    expect(createLifetimes).toHaveLength(3);
  });

  it("500 with a generic message when the database fails, reported with the instance id only", async () => {
    createError = "XX000";
    const res = await create();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not start the session" });
    expect(reports).toEqual([
      { context: "plugin-sessions.create", message: "create_plugin_session failed (XX000)", extra: { instance_id: INSTANCE_A } },
    ]);
  });
});

describe("POST /api/obs-plugin/sessions picks the node (SWIRL-418)", () => {
  const EU = { id: "eu-west", label: "EU West", sort: 10, active: true };
  const US = { id: "us-east", label: "US East", sort: 20, active: true };
  const nodeRow = (id: string, name: string, region: LiveIngestNodeRow["region"], plugin = true, maintenance = false): LiveIngestNodeRow => ({
    id,
    name,
    status: "linked",
    maintenance,
    public_hostname: `${name}.ingest.example.test`,
    public_ip: null,
    live_port: 7000,
    plugin_host: plugin ? `${name}.plugin.example.test` : null,
    plugin_port: plugin ? 7001 : null,
    region,
  });
  const plugin = (name: string) => [{ host: `${name}.plugin.example.test`, port: 7001 }];

  it("follows the account's phone session to its node", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU), nodeRow(NODE_B, "us-1", US)];
    phoneNodeIds.set(USER_A, [NODE_B]);
    const body = await createOk();
    expect(body.ingest).toEqual(plugin("us-1"));
    expect(sessions.get(body.session_id)!.node_id).toBe(NODE_B);
  });

  it("a phone node without a plugin address is skipped: a plugin node of the default region", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU), nodeRow(NODE_B, "us-1", US, false)];
    phoneNodeIds.set(USER_A, [NODE_B]);
    const body = await createOk();
    expect(body.ingest).toEqual(plugin("eu-1"));
    expect(sessions.get(body.session_id)!.node_id).toBe(NODE_A);
  });

  it("no phone session: a live node with a plugin address in the default region", async () => {
    nodeRows = [nodeRow(NODE_B, "us-1", US), nodeRow(NODE_A, "eu-1", EU)];
    phoneNodeIds.set(USER_B, [NODE_B]);
    const body = await createOk();
    expect(body.ingest).toEqual(plugin("eu-1"));
    expect(sessions.get(body.session_id)!.node_id).toBe(NODE_A);
  });

  it("no live node with a plugin address: LIVE_PLUGIN_INGEST_ENDPOINTS and node_id null", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU, false)];
    phoneNodeIds.set(USER_A, [NODE_A]);
    const body = await createOk();
    expect(body.ingest).toEqual(PLUGIN_ENDPOINTS);
    expect(sessions.get(body.session_id)!.node_id).toBeNull();
  });

  it("500 when the phone sessions can't be read; nothing is stored", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU)];
    phoneNodeReadFails = true;
    expect((await create()).status).toBe(500);
    expect(sessions.size).toBe(0);
  });

  it("renew: a bound session whose node still takes plugins renews", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU)];
    const created = await createOk();
    expect((await renew(created.session_id)).status).toBe(200);
  });

  it("renew: 404 when the session's node no longer takes plugins; the row stays", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU), nodeRow(NODE_B, "us-1", US)];
    phoneNodeIds.set(USER_A, [NODE_B]);
    const created = await createOk();
    nodeRows = [nodeRow(NODE_A, "eu-1", EU), nodeRow(NODE_B, "us-1", US, false)];
    const res = await renew(created.session_id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
    expect(sessions.get(created.session_id)!.revoked_at).toBeNull();
  });

  it("renew: 404 for an unbound session once a node with a plugin address exists", async () => {
    const created = await createOk();
    nodeRows = [nodeRow(NODE_A, "eu-1", EU)];
    expect((await renew(created.session_id)).status).toBe(404);
    expect(sessions.get(created.session_id)!.revoked_at).toBeNull();
  });

  it("renew: 404 when the account's phone session is on another plugin node (create race repair)", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU), nodeRow(NODE_B, "us-1", US)];
    const created = await createOk();
    expect(sessions.get(created.session_id)!.node_id).toBe(NODE_A);
    phoneNodeIds.set(USER_A, [NODE_B]);
    expect((await renew(created.session_id)).status).toBe(404);
    expect(sessions.get(created.session_id)!.revoked_at).toBeNull();
    phoneNodeIds.set(USER_A, [NODE_A]);
    expect((await renew(created.session_id)).status).toBe(200);
  });

  it("maintenance: no new plugin lands there, a plugin there keeps renewing, and it follows a phone there", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU, true, true), nodeRow(NODE_B, "eu-2", EU)];
    const fresh = await createOk();
    expect(sessions.get(fresh.session_id)!.node_id).toBe(NODE_B);
    phoneNodeIds.set(USER_A, [NODE_A]);
    const following = await createOk(INSTANCE_A2);
    expect(sessions.get(following.session_id)!.node_id).toBe(NODE_A);
    expect((await renew(following.session_id, INSTANCE_A2)).status).toBe(200);
  });

  it("renew: an unbound session renews while only nodes in maintenance take plugins", async () => {
    const created = await createOk();
    nodeRows = [nodeRow(NODE_A, "eu-1", EU, true, true)];
    expect((await renew(created.session_id)).status).toBe(200);
  });

  it("renew: an unbound session renews while no node takes plugins", async () => {
    const created = await createOk();
    nodeRows = [nodeRow(NODE_A, "eu-1", EU, false)];
    expect((await renew(created.session_id)).status).toBe(200);
  });

  it("the node lookup serves a bound session on its node only; unbound on any (SE9)", async () => {
    nodeRows = [nodeRow(NODE_A, "eu-1", EU)];
    const bound = await createOk();
    expect((await lookup(bound.session_id, NODE_B_KEY)).status).toBe(404);
    expect((await lookup(bound.session_id, NODE_A_KEY)).status).toBe(200);
    nodeRows = [];
    const unbound = await createOk(INSTANCE_A2);
    expect((await lookup(unbound.session_id, NODE_A_KEY)).status).toBe(200);
    expect((await lookup(unbound.session_id, NODE_B_KEY)).status).toBe(200);
  });
});

describe("limits", () => {
  it("6 creates a minute per instance, then 429 with Retry-After; other instances go on", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    for (let i = 0; i < 6; i++) await createOk();
    setSystemTime(new Date("2026-11-26T11:00:20.000Z"));
    const res = await create();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("40");
    expect(await res.json()).toEqual({ error: "Too many attempts. Try again later." });
    expect(sessions.size).toBe(6);
    await createOk(INSTANCE_A2);
    setSystemTime(new Date("2026-11-26T11:01:00.100Z"));
    await createOk();
  });

  it("120 unknown-token creates a minute per IP, counted before the token is read", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const ip = "203.0.113.50";
    for (let i = 0; i < 120; i++) expect((await post("/sessions", `Bearer ${newPluginToken()}`, ip)).status).toBe(401);
    expect(instanceLookups).toBe(120);
    const res = await post("/sessions", `Bearer ${newPluginToken()}`, ip);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(instanceLookups).toBe(120);
    // Another IP is not affected.
    await createOk();
  });

  it("120 unknown-token renews and ends a minute per IP, counted before the token is read, apart from the creates", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const ip = "203.0.113.60";
    const created = await createOk();
    for (let i = 0; i < 60; i++) {
      expect((await post(`/sessions/${created.session_id}/renew`, `Bearer ${newPluginToken()}`, ip)).status).toBe(401);
      expect((await post(`/sessions/${created.session_id}/end`, `Bearer ${newPluginToken()}`, ip)).status).toBe(401);
    }
    const reads = instanceLookups;
    const unknown = `Bearer ${newPluginToken()}`;
    for (const res of [await post(`/sessions/${created.session_id}/renew`, unknown, ip), await post(`/sessions/${created.session_id}/end`, unknown, ip)]) {
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(await res.json()).toEqual({ error: "Too many attempts. Try again later." });
    }
    expect(instanceLookups).toBe(reads);
    // Creates from that IP have their own count.
    expect((await create(INSTANCE_A2, ip)).status).toBe(201);
    setSystemTime(new Date("2026-11-26T11:01:00.100Z"));
    expect((await post(`/sessions/${created.session_id}/end`, unknown, ip)).status).toBe(401);
  });

  it("parallel creates can't slip past the instance limit", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => create()));
    expect(results.filter((r) => r.status === 201)).toHaveLength(6);
    expect(results.filter((r) => r.status === 429)).toHaveLength(14);
  });

  it("reports once when an instance opens more than 10 sessions in an hour", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    for (let i = 0; i < 6; i++) await createOk();
    setSystemTime(new Date("2026-11-26T11:01:01.000Z"));
    for (let i = 0; i < 4; i++) await createOk();
    expect(reports).toHaveLength(0);
    await createOk();
    await createOk();
    expect(reports).toEqual([
      {
        context: "plugin-sessions.many-sessions",
        message: "plugin instance opened more than 10 sessions in an hour",
        extra: { instance_id: INSTANCE_A },
      },
    ]);
  });
});

describe("LIVE_PLUGIN_MIN_VERSION (SWIRL-149)", () => {
  let env: Record<string, unknown>;
  beforeAll(async () => {
    ({ env } = (await import("@/env")) as unknown as { env: Record<string, unknown> });
  });
  afterEach(() => {
    delete env.LIVE_PLUGIN_MIN_VERSION;
  });
  const createAs = (ua: string) =>
    app.request("/api/obs-plugin/sessions", {
      method: "POST",
      headers: { "cf-connecting-ip": nextIp(), Authorization: `Bearer ${tokenOf(INSTANCE_A)}`, "User-Agent": ua },
    });

  it("a plugin below the minimum gets 426 please-update and no session; renew still works", async () => {
    const { PLUGIN_UPDATE_MESSAGE } = await import("@/modules/live-sessions/client-version");
    const { session_id } = await createOk();
    env.LIVE_PLUGIN_MIN_VERSION = "0.2.0";
    const res = await createAs("streamwizard-obs-plugin/0.1.0");
    expect(res.status).toBe(426);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "Update required", message: PLUGIN_UPDATE_MESSAGE, min_version: "0.2.0" });
    expect(sessions.size).toBe(1);
    expect((await renew(session_id)).status).toBe(200);
    expect((await createAs("streamwizard-obs-plugin/0.2.0")).status).toBe(201);
  });

  it("stores the plugin build from the User-Agent as x.y.z; the node lookup returns it (SWIRL-327)", async () => {
    const res = await createAs("streamwizard-obs-plugin/0.3.1-rc2 libcurl/8.5");
    expect(res.status).toBe(201);
    const { session_id } = (await res.json()) as Created;
    expect(sessions.get(session_id)!.client_build).toBe("0.3.1");
    const body = (await (await lookup(session_id)).json()) as { client_build: string | null };
    expect(body.client_build).toBe("0.3.1");
  });

  it("no, other or garbage User-Agent stores null; the node lookup returns null", async () => {
    for (const ua of ["", "curl/8.0", "streamwizard-obs-plugin/abc", "streamwizard-obs-plugin/1.2", "streamwizard-obs-plugin/70000.0.0", "streamwizard-live-android/1.2.3"]) {
      const { session_id } = (await (await createAs(ua)).json()) as Created;
      expect(sessions.get(session_id)!.client_build).toBeNull();
      expect(((await (await lookup(session_id)).json()) as { client_build: string | null }).client_build).toBeNull();
    }
  });
});

describe("POST /api/obs-plugin/sessions/:session_id/renew", () => {
  it("moves the expiry to now plus the lifetime; the node sees it, with the same secret", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    setSystemTime(new Date("2026-11-27T10:00:00.000Z"));
    const res = await renew(created.session_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // No secret in a renewal: only create returns one.
    expect(await res.json()).toEqual({ session_id: created.session_id, expires_at: "2026-11-28T10:00:00.000Z", expires_in: 86400 });

    const seen = (await (await lookup(created.session_id)).json()) as { expires_at: string; session_secret: string };
    expect(seen.expires_at).toBe("2026-11-28T10:00:00.000Z");
    expect(seen.session_secret).toBe(created.session_secret);
  });

  it("one 404 for unknown, malformed, another instance's, ended, revoked, expired and without access", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const expectNotFound = async (res: Response) => {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    };
    await expectNotFound(await renew("9f3c2a71e04b5d18"));
    await expectNotFound(await renew("NOT-A-WIRE-ID"));

    const mine = await createOk(INSTANCE_A);
    // Another instance of the same account, and another account's.
    await expectNotFound(await renew(mine.session_id, INSTANCE_A2));
    await expectNotFound(await renew(mine.session_id, INSTANCE_B));

    planHolders.delete(USER_A);
    await expectNotFound(await renew(mine.session_id));
    planHolders.add(USER_A);

    sessions.get(mine.session_id)!.ended_at = new Date().toISOString();
    await expectNotFound(await renew(mine.session_id));

    const replaced = await createOk(INSTANCE_A2);
    await createOk(INSTANCE_A2);
    await expectNotFound(await renew(replaced.session_id, INSTANCE_A2));

    const old = await createOk(INSTANCE_B);
    setSystemTime(new Date("2026-11-27T11:00:00.000Z"));
    await expectNotFound(await renew(old.session_id, INSTANCE_B));
  });

  it("401 for a revoked or unknown token", async () => {
    const created = await createOk();
    revokeInstance(INSTANCE_A);
    const res = await renew(created.session_id);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(INVALID_TOKEN);
    expect((await post(`/sessions/${created.session_id}/renew`, `Bearer ${newPluginToken()}`)).status).toBe(401);
    expect((await post(`/sessions/${created.session_id}/renew`, null)).status).toBe(401);
  });

  it("10 renewals a minute per instance, then 429 with Retry-After", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    for (let i = 0; i < 10; i++) expect((await renew(created.session_id)).status).toBe(200);
    const res = await renew(created.session_id);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    setSystemTime(new Date("2026-11-26T11:01:00.100Z"));
    expect((await renew(created.session_id)).status).toBe(200);
  });

  it("500 with a generic message when the database fails", async () => {
    const created = await createOk();
    renewError = "XX000";
    const res = await renew(created.session_id);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not renew the session" });
    expect(reports.map((r) => r.extra)).toEqual([{ instance_id: INSTANCE_A }]);
  });
});

describe("POST /api/obs-plugin/sessions/:session_id/end", () => {
  it("ends the instance's session; the node stops getting it", async () => {
    const created = await createOk();
    const res = await end(created.session_id);
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(sessions.get(created.session_id)!.ended_at).not.toBeNull();
    expect((await lookup(created.session_id)).status).toBe(404);
  });

  it("is idempotent, also for a revoked session", async () => {
    const first = await createOk();
    await createOk();
    expect((await end(first.session_id)).status).toBe(204);
    expect((await end(first.session_id)).status).toBe(204);
  });

  it("another instance's session gets the same 404 as a missing or malformed one", async () => {
    const created = await createOk();
    for (const res of [await end(created.session_id, INSTANCE_A2), await end(created.session_id, INSTANCE_B), await end("9f3c2a71e04b5d18"), await end("nope")]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
    expect(sessions.get(created.session_id)!.ended_at).toBeNull();
  });

  it("401 for a revoked or unknown token", async () => {
    const created = await createOk();
    expect((await post(`/sessions/${created.session_id}/end`, `Bearer ${newPluginToken()}`)).status).toBe(401);
    expect((await post(`/sessions/${created.session_id}/end`, null)).status).toBe(401);
    revokeInstance(INSTANCE_A);
    expect((await end(created.session_id)).status).toBe(401);
  });
});

describe("GET /api/ingest-nodes/plugin-sessions/:session_id", () => {
  it("returns the session, the secret the plugin got, the owner, the instance and the account's active output keys", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    const res = await lookup(created.session_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      session_id: created.session_id,
      session_secret: created.session_secret,
      protocol_version: 1,
      user_id: USER_A,
      instance_id: INSTANCE_A,
      client_build: null,
      output_keys: ["out-a-1", "out-a-2"],
      feeds: [
        { id: FEED_A1, output_key: "out-a-1" },
        { id: FEED_A2, output_key: "out-a-2" },
      ],
      created_at: "2026-11-26T11:00:00.000Z",
      expires_at: "2026-11-27T11:00:00.000Z",
      latency_ms: 300,
    });
  });

  it("reads the output keys at every lookup", async () => {
    const created = await createOk();
    outputKeys.find((o) => o.output_key === "out-a-1")!.is_active = false;
    outputKeys.push({ id: FEED_A3, label: "New", user_id: USER_A, output_key: "out-a-3", is_active: true });
    const body = (await (await lookup(created.session_id)).json()) as { output_keys: string[]; feeds: unknown };
    expect(body.output_keys).toEqual(["out-a-2", "out-a-3"]);
    expect(body.feeds).toEqual([
      { id: FEED_A2, output_key: "out-a-2" },
      { id: FEED_A3, output_key: "out-a-3" },
    ]);
  });

  it("one 404 for unknown, malformed, ended, revoked, expired, instance revoked and account without access", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const expectNotFound = async (res: Response) => {
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual(NOT_FOUND);
    };
    await expectNotFound(await lookup("9f3c2a71e04b5d18"));
    await expectNotFound(await lookup("NOT-A-WIRE-ID"));

    const ended = await createOk(INSTANCE_A);
    await end(ended.session_id);
    await expectNotFound(await lookup(ended.session_id));

    const replaced = await createOk(INSTANCE_A);
    const current = await createOk(INSTANCE_A);
    await expectNotFound(await lookup(replaced.session_id));

    planHolders.delete(USER_A);
    await expectNotFound(await lookup(current.session_id));
    planHolders.add(USER_A);
    expect((await lookup(current.session_id)).status).toBe(200);

    // An instance that is revoked while its session row was left open.
    instances.get(INSTANCE_A)!.revoked_at = new Date().toISOString();
    await expectNotFound(await lookup(current.session_id));

    const old = await createOk(INSTANCE_B);
    setSystemTime(new Date("2026-11-27T11:00:00.000Z"));
    await expectNotFound(await lookup(old.session_id));
  });

  it("needs a node API key: a plugin token opens nothing here, a node key nothing on the plugin routes", async () => {
    const created = await createOk();
    expect((await app.request(`/api/ingest-nodes/plugin-sessions/${created.session_id}`)).status).toBe(401);
    expect((await lookup(created.session_id, tokenOf(INSTANCE_A))).status).toBe(401);
    expect((await post("/sessions", `Bearer ${NODE_A_KEY}`)).status).toBe(401);
  });

  it("500 without the secret when it can't be decrypted", async () => {
    const created = await createOk();
    sessions.get(created.session_id)!.secret_tag = Buffer.alloc(16).toString("base64");
    const res = await lookup(created.session_id);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(created.session_secret);
    expect(reports.map((r) => r.context)).toEqual(["plugin-sessions.decrypt"]);
  });

  it("over 60 misses a miss gets 429 and is reported once; a valid session is still served", async () => {
    const created = await createOk();
    for (let i = 0; i < 60; i++) expect((await lookup(unknownId(i))).status).toBe(404);
    expect(reports).toHaveLength(0);
    for (const id of [unknownId(60), "nope", unknownId(61)]) {
      const res = await lookup(id);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await res.json()).toEqual({ error: "Too many unknown sessions" });
    }
    expect(reports).toEqual([
      { context: "plugin-sessions.miss-limit", message: "ingest node over its plugin session miss limit", extra: { node_id: NODE_A } },
    ]);
    expect((await lookup(created.session_id)).status).toBe(200);
    // Another node has its own count.
    expect((await lookup(unknownId(0), NODE_B_KEY)).status).toBe(404);
  });

  it("has its own counters: plugin misses don't use up the phone lookups', and the other way round", async () => {
    const phoneLookup = (id: string) =>
      app.request(`/api/ingest-nodes/live-sessions/${id}`, { headers: { Authorization: `Bearer ${NODE_A_KEY}` } });
    for (let i = 0; i < 60; i++) expect((await lookup(unknownId(i))).status).toBe(404);
    expect((await lookup(unknownId(60))).status).toBe(429);
    for (let i = 0; i < 60; i++) expect((await phoneLookup(unknownId(i))).status).toBe(404);
    expect((await phoneLookup(unknownId(60))).status).toBe(429);

    resetPluginSessionLookupLimits();
    expect((await lookup(unknownId(60))).status).toBe(404);
    expect((await phoneLookup(unknownId(61))).status).toBe(429);
  });

  it("a burst of 100 lookups passes, then 429 with Retry-After 1, valid sessions included", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    const burst = await Promise.all(Array.from({ length: 100 }, () => lookup(created.session_id)));
    expect(burst.every((r) => r.status === 200)).toBe(true);
    const res = await lookup(created.session_id);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("1");
    expect(await res.json()).toEqual({ error: "Too many requests" });
    expect((await lookup(created.session_id, NODE_B_KEY)).status).toBe(200);
  });
});

describe("GET /api/obs-plugin/feeds", () => {
  const feeds = (auth: string | null, ip = nextIp()) =>
    app.request("/api/obs-plugin/feeds", {
      headers: { "cf-connecting-ip": ip, ...(auth !== null ? { Authorization: auth } : {}) },
    });
  const KEY_VALUES = ["out-a-1", "out-a-off", "out-a-2", "out-b-1"];
  const expectNoKeys = (text: string) => {
    expect(text).not.toContain("output_key");
    for (const key of KEY_VALUES) expect(text).not.toContain(key);
  };

  it("a valid token gets its account's active feeds, oldest first, id and name only", async () => {
    const res = await feeds(`Bearer ${tokenOf(INSTANCE_A)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      feeds: [
        { id: FEED_A1, name: "Main cam" },
        { id: FEED_A2, name: "Backpack" },
      ],
    });
    expectNoKeys(text);
  });

  it("another account's feeds never appear", async () => {
    const text = await (await feeds(`Bearer ${tokenOf(INSTANCE_B)}`)).text();
    expect(JSON.parse(text)).toEqual({ feeds: [{ id: FEED_B1, name: "B cam" }] });
    expect(text).not.toContain(FEED_A1);
    expect(text).not.toContain(FEED_A2);
  });

  it("one 401 for a revoked, unknown, malformed or missing token, with no feed data", async () => {
    revokeInstance(INSTANCE_A);
    for (const auth of [`Bearer ${tokenOf(INSTANCE_A)}`, `Bearer ${newPluginToken()}`, "Bearer swlp_short", null]) {
      const res = await feeds(auth);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(JSON.parse(text)).toEqual(INVALID_TOKEN);
      expect(text).not.toContain("feed");
      expectNoKeys(text);
    }
  });

  it("403 when the account has no access, 500 without detail when the token read fails", async () => {
    planHolders.delete(USER_A);
    const res = await feeds(`Bearer ${tokenOf(INSTANCE_A)}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This account has no access to StreamWizard Live" });
    instanceLookupFails = true;
    const failed = await feeds(`Bearer ${tokenOf(INSTANCE_B)}`);
    expect(failed.status).toBe(500);
    expectNoKeys(await failed.text());
  });

  it("429 with Retry-After over the per-instance and per-IP limits", async () => {
    for (let i = 0; i < 30; i++) expect((await feeds(`Bearer ${tokenOf(INSTANCE_A)}`)).status).toBe(200);
    const res = await feeds(`Bearer ${tokenOf(INSTANCE_A)}`);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    for (let i = 0; i < 120; i++) await feeds(`Bearer ${newPluginToken()}`, "203.0.113.9");
    const before = instanceLookups;
    const ipRes = await feeds(`Bearer ${newPluginToken()}`, "203.0.113.9");
    expect(ipRes.status).toBe(429);
    expect(instanceLookups).toBe(before);
  });
});

describe("secrets stay out of logs, reports and errors", () => {
  it("no plugin token or session secret in console output, reports or error answers", async () => {
    const created = await createOk();
    const second = await createOk(INSTANCE_A2);
    const texts: string[] = [];
    const keep = async (res: Response) => texts.push(await res.text());

    // Failure paths: a database error on create and on renew, a failed token
    // read, an undecryptable secret, dead tokens, over the limits.
    createError = "XX000";
    await keep(await create(INSTANCE_B));
    createError = null;
    renewError = "XX000";
    await keep(await renew(created.session_id));
    renewError = null;
    instanceLookupFails = true;
    await keep(await create(INSTANCE_B));
    instanceLookupFails = false;
    sessions.get(second.session_id)!.secret_tag = Buffer.alloc(16).toString("base64");
    await keep(await lookup(second.session_id));
    const unknown = newPluginToken();
    await keep(await post("/sessions", `Bearer ${unknown}`));
    revokeInstance(INSTANCE_A);
    await keep(await create(INSTANCE_A));
    await keep(await renew(created.session_id));
    for (let i = 0; i < 7; i++) await keep(await create(INSTANCE_A2));
    await keep(await end(second.session_id, INSTANCE_A2));

    const output = [logged.join("\n"), JSON.stringify(reports), ...texts].join("\n");
    expect(reports.length).toBeGreaterThan(0);
    for (const secret of [...tokens.values(), unknown, created.session_secret, second.session_secret]) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain(hash(secret));
    }
    expect(output).not.toContain("swlp_");
    expect(output).not.toContain("Bearer");
  });
});

// SWIRL-455: a cloud node's OBS instances share one IP. Made-up tokens from
// that IP fill its miss bucket, but must not refuse a known valid instance.
describe("per-IP limits count misses only (SWIRL-455)", () => {
  const NODE_IP = "203.0.113.80";
  const feedList = (auth: string, ip: string) =>
    app.request("/api/obs-plugin/feeds", { headers: { "cf-connecting-ip": ip, Authorization: auth } });
  const fill = async (path: string) => {
    for (let i = 0; ; i++) {
      const res = path === "/feeds" ? await feedList(`Bearer ${newPluginToken()}`, NODE_IP) : await post(path, `Bearer ${newPluginToken()}`, NODE_IP);
      if (res.status === 429) return i;
      expect(res.status).toBe(401);
    }
  };

  it("a known instance's create, renew, end and feed list go on from an IP full of misses", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk(); // known from now on
    expect(await fill("/sessions")).toBe(120);
    expect(await fill(`/sessions/${created.session_id}/renew`)).toBe(120);
    expect(await fill("/feeds")).toBe(120);

    // Unknown tokens from the full IP still get 429, without a read.
    const reads = instanceLookups;
    expect((await post("/sessions", `Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(429);
    expect((await post(`/sessions/${created.session_id}/end`, `Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(429);
    expect((await feedList(`Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(429);
    expect(instanceLookups).toBe(reads);

    const again = await create(INSTANCE_A, NODE_IP);
    expect(again.status).toBe(201);
    const { session_id } = (await again.json()) as Created;
    expect((await renew(session_id, INSTANCE_A, NODE_IP)).status).toBe(200);
    expect((await feedList(`Bearer ${tokenOf(INSTANCE_A)}`, NODE_IP)).status).toBe(200);
    expect((await end(session_id, INSTANCE_A, NODE_IP)).status).toBe(204);
  });

  it("a valid token's read gives its IP attempt back", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    for (let i = 0; i < 119; i++) expect((await post("/sessions", `Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(401);
    // The 120th attempt is a never-seen valid token: counted, then refunded.
    expect((await create(INSTANCE_B, NODE_IP)).status).toBe(201);
    expect((await post("/sessions", `Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(401);
    expect((await post("/sessions", `Bearer ${newPluginToken()}`, NODE_IP)).status).toBe(429);
  });

  it("a known token still hits its per-instance limits, before the read", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    for (let i = 0; i < 5; i++) await createOk();
    let reads = instanceLookups;
    expect((await create(INSTANCE_A, NODE_IP)).status).toBe(429);
    expect(instanceLookups).toBe(reads);

    for (let i = 0; i < 10; i++) expect((await end(created.session_id, INSTANCE_A, NODE_IP)).status).toBe(204);
    reads = instanceLookups;
    const res = await end(created.session_id, INSTANCE_A, NODE_IP);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(instanceLookups).toBe(reads);
  });

  it("a revoked token stops at once, also when it was known", async () => {
    const created = await createOk();
    expect((await feedList(`Bearer ${tokenOf(INSTANCE_A)}`, NODE_IP)).status).toBe(200);
    revokeInstance(INSTANCE_A);
    expect((await create(INSTANCE_A, NODE_IP)).status).toBe(401);
    expect((await renew(created.session_id, INSTANCE_A, NODE_IP)).status).toBe(401);
    expect((await end(created.session_id, INSTANCE_A, NODE_IP)).status).toBe(401);
    expect((await feedList(`Bearer ${tokenOf(INSTANCE_A)}`, NODE_IP)).status).toBe(401);
  });

  it("a known token's renew and end still pass from a full IP a day later (cache outlives the session)", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const created = await createOk();
    for (const at of ["2026-11-26T12:00:01.000Z", "2026-11-27T10:00:00.000Z"]) {
      setSystemTime(new Date(at));
      expect(await fill(`/sessions/${created.session_id}/renew`)).toBe(120);
      expect((await renew(created.session_id, INSTANCE_A, NODE_IP)).status).toBe(200);
      expect((await feedList(`Bearer ${tokenOf(INSTANCE_A)}`, NODE_IP)).status).toBe(200);
    }
    expect((await end(created.session_id, INSTANCE_A, NODE_IP)).status).toBe(204);
  });

  /** An instance the web app makes while the node is flooded: never seen by this replica. */
  const addInstance = (id: string) => {
    tokens.set(id, newPluginToken());
    instances.set(id, { id, user_id: USER_B, kind: "home", name: "New PC", token_hash: hash(tokenOf(id)), revoked_at: null, last_used_at: null, last_ip: null });
  };
  const INSTANCE_NEW = "1a570000-0000-4000-8000-0000000000c1";

  it("a never-seen valid token passes a full IP through the bulk reload, within ~10 s", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    expect(await fill("/sessions")).toBe(120);
    expect(bulkLookups).toBe(1); // the 121st miss reloaded once
    // Already loaded by that reload, though never called with.
    expect((await create(INSTANCE_B, NODE_IP)).status).toBe(201);
    addInstance(INSTANCE_NEW);
    expect((await create(INSTANCE_NEW, NODE_IP)).status).toBe(429);
    setSystemTime(new Date("2026-11-26T11:00:10.100Z"));
    const created = await create(INSTANCE_NEW, NODE_IP);
    expect(created.status).toBe(201);
    expect(bulkLookups).toBe(2);
    const { session_id } = (await created.json()) as Created;
    expect((await end(session_id, INSTANCE_NEW, NODE_IP)).status).toBe(204);
  });

  it("the bulk reload runs at most once per 10 s under a flood, one at a time", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    await fill("/sessions");
    expect(bulkLookups).toBe(1);
    const flood = () => Promise.all(Array.from({ length: 50 }, () => post("/sessions", `Bearer ${newPluginToken()}`, NODE_IP)));
    for (const res of await flood()) expect(res.status).toBe(429);
    setSystemTime(new Date("2026-11-26T11:00:09.900Z"));
    for (const res of await flood()) expect(res.status).toBe(429);
    expect(bulkLookups).toBe(1);
    setSystemTime(new Date("2026-11-26T11:00:10.100Z"));
    for (const res of await flood()) expect(res.status).toBe(429);
    expect(bulkLookups).toBe(2);
  });

  it("the bulk reload skips revoked instances; a failed reload is a 429, not a 401", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    revokeInstance(INSTANCE_B);
    await fill("/sessions");
    const reads = instanceLookups;
    expect((await create(INSTANCE_B, NODE_IP)).status).toBe(429);
    expect(instanceLookups).toBe(reads);
    addInstance(INSTANCE_NEW);
    setSystemTime(new Date("2026-11-26T11:00:10.100Z"));
    bulkLookupFails = true;
    expect((await create(INSTANCE_NEW, NODE_IP)).status).toBe(429);
    expect(reports.map((r) => r.context)).toEqual(["plugin-sessions.known-tokens"]);
  });

  it("a hung bulk reload gives 429 within 2 s and doesn't block the next reload", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    bulkLookupHangs = true;
    const started = performance.now();
    expect(await fill("/sessions")).toBe(120);
    expect(performance.now() - started).toBeLessThan(2500);
    expect(bulkLookups).toBe(1);
    expect(reports.map((r) => r.context)).toEqual(["plugin-sessions.known-tokens"]);
    bulkLookupHangs = false;
    setSystemTime(new Date("2026-11-26T11:00:10.100Z"));
    expect((await create(INSTANCE_B, NODE_IP)).status).toBe(201);
    expect(bulkLookups).toBe(2);
  });
});
