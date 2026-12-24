import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { randomBytes } from "crypto";
import { Hono } from "hono";
import type { PluginSessionLookup } from "@repo/supabase/queries/obs-plugin/plugin-sessions";

// GET /api/ingest-nodes/plugin-sessions/:session_id: what an ingest node gets
// for an OBS plugin's session, and what tells it to end the connection. The
// limits are the ones of the phone's sessions (live-sessions.test.ts); here only
// that each kind has its own count.

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: undefined, LIVE_PLUGIN_LATENCY_MS: 300 } }));

const nodeQueries = await import("@repo/supabase/queries/ingest/nodes");
const accountKeys = await import("@repo/supabase/queries/ingest/account-keys");
const liveQueries = await import("@repo/supabase/queries/ingest/live-sessions");
const pluginQueries = await import("@repo/supabase/queries/obs-plugin/plugin-sessions");
const access = await import("@/modules/live-sessions/access");
const sentry = await import("@repo/sentry");
const { encryptToken } = await import("@repo/supabase/crypto");
const { env } = await import("@/env");

const NODE = "aaaaaaaa-0000-4000-8000-0000000000d1";
const OTHER_NODE = "bbbbbbbb-0000-4000-8000-0000000000d2";
const NODE_KEY = `plugin-lookup-${randomBytes(8).toString("hex")}`;
const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const INSTANCE = "1a570000-0000-4000-8000-0000000000a1";
const WIRE_ID = "7b1c2a71e04b5d18";
const SECRET = randomBytes(32).toString("base64url");
const OUTPUTS = [
  { id: "feed0000-0000-4000-8000-0000000000a1", label: "Main cam", output_key: "out-a-1" },
  { id: "feed0000-0000-4000-8000-0000000000a2", label: "Backpack", output_key: "out-a-2" },
];

const spies = {
  nodeByKey: spyOn(nodeQueries, "lookupIngestNodeByApiKeyHash"),
  session: spyOn(pluginQueries, "getPluginSessionByWireId"),
  phoneSession: spyOn(liveQueries, "getLiveSessionByWireId"),
  outputKeys: spyOn(accountKeys, "getActiveOutputKeysForUser"),
  hasAccess: spyOn(access, "accountHasLiveAccess"),
  report: spyOn(sentry, "reportError"),
};
afterAll(() => {
  for (const spy of Object.values(spies)) spy.mockRestore();
});

let app: Hono;
let resetLimits: () => void;
/** The stored session. undefined: no such row. */
let row: PluginSessionLookup | undefined;

beforeAll(async () => {
  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  const { resetPluginSessionLookupLimits } = await import("./plugin-sessions");
  const { resetLiveSessionLookupLimits } = await import("./live-sessions");
  resetLimits = () => {
    resetPluginSessionLookupLimits();
    resetLiveSessionLookupLimits();
  };
  app = new Hono();
  app.route("/api/ingest-nodes", ingestNodeRoutes);
});

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

beforeEach(() => {
  resetLimits();
  // Module mocks are shared between test files.
  Object.assign(env, { LIVE_PLUGIN_LATENCY_MS: 300 });
  const secret = encryptToken(SECRET);
  row = {
    wire_id: WIRE_ID,
    instance_id: INSTANCE,
    user_id: USER,
    secret_ciphertext: secret.ciphertext,
    secret_iv: secret.iv,
    secret_tag: secret.authTag,
    protocol_version: 1,
    created_at: "2026-11-26T11:00:00.123456+00:00",
    expires_at: inAnHour(),
    ended_at: null,
    revoked_at: null,
    node_id: NODE,
    client_build: "0.3.1",
    instance_revoked: false,
  };
  spies.nodeByKey.mockReset().mockResolvedValue(NODE);
  spies.session.mockReset().mockImplementation(async (_c, wireId) => (wireId === WIRE_ID && row ? row : null));
  spies.phoneSession.mockReset().mockResolvedValue(null);
  spies.outputKeys.mockReset().mockResolvedValue(OUTPUTS);
  spies.hasAccess.mockReset().mockResolvedValue(true);
  spies.report.mockReset().mockReturnValue(undefined);
});

const lookup = (wireId = WIRE_ID, kind = "plugin-sessions", key: string | null = NODE_KEY) =>
  app.request(`/api/ingest-nodes/${kind}/${wireId}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
const statusOf = async (...args: Parameters<typeof lookup>) => (await lookup(...args)).status;
const unknownId = (i: number) => `ffffffff${String(i).padStart(8, "0")}`;

/** The one answer that ends a connection. */
async function expectRevoked(res: Response) {
  expect(res.status).toBe(404);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: "Session not found", revoked: true });
}

describe("a session the node may serve", () => {
  it("comes with its secret, owner, instance, the account's feeds, times, delay and build", async () => {
    const res = await lookup();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      session_id: WIRE_ID,
      session_secret: SECRET,
      protocol_version: 1,
      user_id: USER,
      instance_id: INSTANCE,
      output_keys: ["out-a-1", "out-a-2"],
      feeds: [
        { id: OUTPUTS[0]!.id, output_key: "out-a-1" },
        { id: OUTPUTS[1]!.id, output_key: "out-a-2" },
      ],
      created_at: "2026-11-26T11:00:00.123Z",
      expires_at: row!.expires_at,
      latency_ms: 300,
      client_build: "0.3.1",
    });
    expect(spies.outputKeys.mock.calls[0]![1]).toBe(USER);
  });

  it("without a known build says so", async () => {
    row!.client_build = null;
    expect(await (await lookup()).json()).toMatchObject({ client_build: null });
  });

  it("gets the output keys as they are at each lookup", async () => {
    await lookup();
    spies.outputKeys.mockResolvedValue([OUTPUTS[1]!]);
    expect(await (await lookup()).json()).toMatchObject({
      output_keys: ["out-a-2"],
      feeds: [{ id: OUTPUTS[1]!.id, output_key: "out-a-2" }],
    });
  });

  it("is served by the node it is bound to, and by any node when it isn't bound", async () => {
    row!.node_id = null;
    expect(await statusOf()).toBe(200);
    row!.node_id = OTHER_NODE;
    resetLimits();
    await expectRevoked(await lookup());
  });

  it("needs a node API key", async () => {
    expect(await statusOf(WIRE_ID, "plugin-sessions", null)).toBe(401);
    expect(spies.session).not.toHaveBeenCalled();
  });
});

describe("a session that may not go on is answered as revoked, however many ids the node got wrong", () => {
  it.each<[string, () => void]>([
    ["ended", () => (row!.ended_at = "2026-11-26T11:30:00Z")],
    ["revoked", () => (row!.revoked_at = "2026-11-26T11:30:00Z")],
    ["expired", () => (row!.expires_at = new Date(Date.now() - 1).toISOString())],
    ["of a revoked plugin instance", () => (row!.instance_revoked = true)],
    ["of an account without access", () => spies.hasAccess.mockResolvedValue(false)],
    ["deleted, with its instance or its account", () => (row = undefined)],
  ])("%s", async (_what, happens) => {
    expect(await statusOf()).toBe(200);
    for (let i = 0; i < 61; i++) await lookup(unknownId(i));
    expect(spies.report).toHaveBeenCalledTimes(1);
    happens();
    await expectRevoked(await lookup());
  });

  it("an unknown id and one that can't be an id get the same answer", async () => {
    await expectRevoked(await lookup(unknownId(0)));
    await expectRevoked(await lookup("NOT-A-WIRE-ID"));
    expect(spies.session).toHaveBeenCalledTimes(1);
  });
});

describe("a session that can't be read is a 500, never revoked", () => {
  it.each([
    ["session", () => spies.session.mockRejectedValue(new Error("plugin: session read refused"))],
    ["account's access", () => spies.hasAccess.mockRejectedValue(new Error("plugin: access read refused"))],
    ["output keys", () => spies.outputKeys.mockRejectedValue(new Error("plugin: key read refused"))],
  ])("the %s", async (_what, fails) => {
    fails();
    for (let i = 0; i < 2; i++) {
      const res = await lookup();
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Could not look up the session" });
    }
    expect(spies.report.mock.calls).toEqual([[expect.any(Error), "ingest-nodes.plugin-session", { nodeId: NODE, sessionId: WIRE_ID }]]);
  });

  it("the secret, which stays out of the answer", async () => {
    row!.secret_tag = Buffer.alloc(16).toString("base64");
    const res = await lookup();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(SECRET);
  });
});

describe("the limits", () => {
  afterEach(() => {
    setSystemTime();
  });

  it("count the plugin's sessions and the phones' apart", async () => {
    for (let i = 0; i < 61; i++) await expectRevoked(await lookup(unknownId(i)));
    for (let i = 0; i < 60; i++) expect(await statusOf(unknownId(i), "live-sessions")).toBe(404);
    expect(spies.report.mock.calls as unknown[]).toEqual([
      [expect.objectContaining({ message: "ingest node over its plugin session miss limit" }), "ingest-nodes.plugin-session-misses", { nodeId: NODE }],
    ]);
    expect(await statusOf(unknownId(60), "live-sessions")).toBe(404);
    expect(spies.report).toHaveBeenCalledTimes(2);
  });

  it("let 200 lookups through at once and refuse the rest for a second", async () => {
    setSystemTime(new Date());
    const answers = await Promise.all(Array.from({ length: 201 }, () => lookup()));
    expect(answers.filter((res) => res.status === 200)).toHaveLength(200);
    const refused = answers.find((res) => res.status === 429)!;
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(await refused.json()).toEqual({ error: "Too many requests" });
  });

  it("never refuse the checks of a full node: 1024 plugins, each every 30 seconds", async () => {
    const start = Date.now();
    row!.expires_at = new Date(start + 3_600_000).toISOString();
    const statuses = new Set<number>();
    for (let check = 0; check < 2 * 1024; check++) {
      setSystemTime(new Date(start + (check * 30_000) / 1024));
      statuses.add(await statusOf());
    }
    expect([...statuses]).toEqual([200]);
  });
});
