import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import type { LiveSessionLookup } from "@repo/supabase/queries/ingest/live-sessions";

// GET /api/ingest-nodes/live-sessions/:session_id: what an ingest node gets for
// a phone's session, and what tells it to end the stream. The rows are
// encrypted with the real crypto, and who has access is decided by the real
// code (modules/live-sessions/access.ts) on mocked reads.

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: undefined, LIVE_LATENCY_MS: 2000 } }));

const nodeQueries = await import("@repo/supabase/queries/ingest/nodes");
const ingestQueries = await import("@repo/supabase/queries/ingest/ingest");
const liveQueries = await import("@repo/supabase/queries/ingest/live-sessions");
const subscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
const bans = await import("@repo/supabase/queries/users/banned-accounts");
const users = await import("@repo/supabase/queries/users/user");
const sentry = await import("@repo/sentry");
const { encryptToken } = await import("@repo/supabase/crypto");
const { env } = await import("@/env");

const NODE_A = "aaaaaaaa-0000-4000-8000-0000000000e1";
const NODE_B = "bbbbbbbb-0000-4000-8000-0000000000e2";
const KEY_OF_A = `live-lookup-a-${randomBytes(8).toString("hex")}`;
const KEY_OF_B = `live-lookup-b-${randomBytes(8).toString("hex")}`;
const USER = "0e0e0000-0000-4000-8000-0000000000e1";
const KEY_ID = "4e440000-0000-4000-8000-0000000000e1";
const WIRE_ID = "9f3c2a71e04b5d18";
const SECRET = randomBytes(32).toString("base64url");
const NOW = new Date("2026-11-20T10:00:00.000Z");
const MINUTE = 60_000;

const spies = {
  nodeByKey: spyOn(nodeQueries, "lookupIngestNodeByApiKeyHash"),
  session: spyOn(liveQueries, "getLiveSessionByWireId"),
  outputKeys: spyOn(ingestQueries, "getOutputKeysForKey"),
  plans: spyOn(subscriptions, "usersWithActiveSubscription"),
  banned: spyOn(bans, "listBannedUserIds"),
  profile: spyOn(users, "hasProfile"),
  report: spyOn(sentry, "reportError"),
};
afterAll(() => {
  for (const spy of Object.values(spies)) spy.mockRestore();
});

let app: Hono;
let resetLimits: () => void;
/** The stored session. undefined: no such row. */
let row: LiveSessionLookup | undefined;

beforeAll(async () => {
  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  ({ resetLiveSessionLookupLimits: resetLimits } = await import("./live-sessions"));
  app = new Hono();
  app.route("/api/ingest-nodes", ingestNodeRoutes);
});

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

beforeEach(() => {
  setSystemTime(NOW);
  resetLimits();
  // Module mocks are shared between test files.
  Object.assign(env, { LIVE_LATENCY_MS: 2000 });
  const secret = encryptToken(SECRET);
  row = {
    id: "11110000-0000-4000-8000-0000000000e1",
    wire_id: WIRE_ID,
    user_id: USER,
    key_id: KEY_ID,
    secret_ciphertext: secret.ciphertext,
    secret_iv: secret.iv,
    secret_tag: secret.authTag,
    protocol_version: 1,
    // As PostgREST gives a timestamptz.
    created_at: "2026-11-20T09:59:58.123456+00:00",
    expires_at: "2026-11-21T10:00:00+00:00",
    ended_at: null,
    revoked_at: null,
    latency_ms: 2500,
    latency_max_ms: null,
    node_id: NODE_A,
    key_is_active: true,
    key_label: "Phone",
    key_prefix: "swk_live",
    outage_degraded_ms: null,
    outage_down_ms: null,
    outage_back_ms: null,
  };
  spies.nodeByKey.mockReset().mockImplementation(async (_c, hash) => ({ [hashOf(KEY_OF_A)]: NODE_A, [hashOf(KEY_OF_B)]: NODE_B })[hash] ?? null);
  spies.session.mockReset().mockImplementation(async (_c, wireId) => (wireId === WIRE_ID && row ? row : null));
  spies.outputKeys.mockReset().mockResolvedValue({ data: [{ output_key: "out-1" }, { output_key: "out-2" }], error: null });
  spies.plans.mockReset().mockResolvedValue(new Set([USER]));
  spies.banned.mockReset().mockResolvedValue(new Set());
  spies.profile.mockReset().mockResolvedValue(true);
  spies.report.mockReset().mockReturnValue(undefined);
});
afterEach(() => {
  setSystemTime();
});

const lookup = (wireId = WIRE_ID, key: string | null = KEY_OF_A) =>
  app.request(`/api/ingest-nodes/live-sessions/${wireId}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
const statusOf = async (...args: Parameters<typeof lookup>) => (await lookup(...args)).status;
const unknownId = (i: number) => `ffffffff${String(i).padStart(8, "0")}`;
/** The statuses of `n` lookups of ids that don't exist. */
async function misses(n: number, key = KEY_OF_A) {
  const statuses = new Set<number>();
  for (let i = 0; i < n; i++) statuses.add(await statusOf(unknownId(i), key));
  return [...statuses];
}
const after = (ms: number) => setSystemTime(new Date(NOW.getTime() + ms));

/** The one answer that ends a stream. */
async function expectRevoked(res: Response) {
  expect(res.status).toBe(404);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: "Session not found", revoked: true });
}
/** The stream goes on. Returns the seconds of Retry-After. */
async function expectTooMany(res: Response) {
  expect(res.status).toBe(429);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: "Too many requests" });
  return Number(res.headers.get("retry-after"));
}
/** The report of a node over its limit of unknown ids, with the node only. */
const missReport = (nodeId: string) => [
  expect.objectContaining({ message: "ingest node over its live session miss limit" }),
  "ingest-nodes.live-session-misses",
  { nodeId },
];
const reports = () => spies.report.mock.calls as unknown[];
/** The stream goes on. */
async function expectFailed(res: Response) {
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Could not look up the session" });
}

describe("a session the node may serve", () => {
  it("comes with its secret, owner, output keys, times and delay", async () => {
    const res = await lookup();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      session_id: WIRE_ID,
      session_secret: SECRET,
      protocol_version: 1,
      user_id: USER,
      stream_key_id: KEY_ID,
      output_keys: ["out-1", "out-2"],
      created_at: "2026-11-20T09:59:58.123Z",
      expires_at: "2026-11-21T10:00:00.000Z",
      latency_ms: 2500,
    });
    expect(spies.outputKeys.mock.calls[0]![1]).toBe(KEY_ID);
  });

  it("states the delay stored with it, whatever LIVE_LATENCY_MS is now", async () => {
    Object.assign(env, { LIVE_LATENCY_MS: 4000 });
    expect(await (await lookup()).json()).toMatchObject({ latency_ms: 2500 });
    row!.latency_ms = null as never;
    expect(await (await lookup()).json()).toMatchObject({ latency_ms: 4000 });
  });

  it("states how far the delay may grow and the key's outage thresholds, each only when it has one", async () => {
    Object.assign(row!, { latency_max_ms: 10_000, outage_degraded_ms: 800, outage_back_ms: 0 });
    const body = await (await lookup()).json();
    expect(body).toMatchObject({ latency_ms: 2500, latency_max_ms: 10_000, outage_degraded_ms: 800, outage_back_ms: 0 });
    expect(body).not.toHaveProperty("outage_down_ms");
  });

  it("is served by the node it is bound to, and by any node when it isn't bound", async () => {
    row!.node_id = null;
    expect(await statusOf(WIRE_ID, KEY_OF_A)).toBe(200);
    expect(await statusOf(WIRE_ID, KEY_OF_B)).toBe(200);
    row!.node_id = NODE_B;
    expect(await statusOf(WIRE_ID, KEY_OF_B)).toBe(200);
  });

  it("needs a node API key", async () => {
    expect(await statusOf(WIRE_ID, null)).toBe(401);
    expect(await statusOf(WIRE_ID, "not-a-node-key")).toBe(401);
    expect(spies.session).not.toHaveBeenCalled();
  });
});

describe("a session that may not go on is answered as revoked", () => {
  const over: [string, () => void][] = [
    ["ended", () => (row!.ended_at = NOW.toISOString())],
    ["revoked", () => (row!.revoked_at = NOW.toISOString())],
    ["on a key that was turned off", () => (row!.key_is_active = false)],
    ["of an account without a plan", () => spies.plans.mockResolvedValue(new Set())],
    ["of a banned account", () => spies.banned.mockResolvedValue(new Set([USER]))],
    ["of an account that is being deleted", () => spies.profile.mockResolvedValue(false)],
    ["deleted, with its stream key or its account", () => (row = undefined)],
  ];

  it.each(over)("%s", async (_what, happens) => {
    expect(await statusOf()).toBe(200);
    happens();
    await expectRevoked(await lookup());
  });

  it("expired, from the second it says", async () => {
    setSystemTime(new Date("2026-11-21T09:59:59.000Z"));
    expect(await statusOf()).toBe(200);
    setSystemTime(new Date("2026-11-21T10:00:00.000Z"));
    await expectRevoked(await lookup());
  });

  // Any other answer would keep the stream running.
  it.each(over)("%s, also when the node is over its limit of unknown ids", async (_what, happens) => {
    expect(await statusOf()).toBe(200);
    await misses(61);
    happens();
    for (let i = 0; i < 3; i++) await expectRevoked(await lookup());
  });

  it.each(over)("%s, also when rest-api restarted since the last check", async (_what, happens) => {
    expect(await statusOf()).toBe(200);
    resetLimits();
    await misses(61);
    happens();
    await expectRevoked(await lookup());
  });

  it("and doesn't count as an unknown one", async () => {
    row!.ended_at = NOW.toISOString();
    for (let i = 0; i < 20; i++) await expectRevoked(await lookup());
    await misses(60);
    expect(reports()).toEqual([]);
    await misses(1);
    expect(reports()).toEqual([missReport(NODE_A)]);
  });
});

describe("a session that can't be read is a 500, never revoked", () => {
  it.each([
    ["session", () => spies.session.mockRejectedValue(new Error("live: session read refused"))],
    ["plan", () => spies.plans.mockRejectedValue(new Error("live: plan read refused"))],
    ["ban", () => spies.banned.mockRejectedValue(new Error("live: ban read refused"))],
    ["account", () => spies.profile.mockRejectedValue(new Error("live: account read refused"))],
    ["output keys", () => spies.outputKeys.mockResolvedValue({ data: null, error: new Error("live: key read refused") })],
  ])("the %s", async (_what, fails) => {
    fails();
    await expectFailed(await lookup());
    // The node asks again every minute: one report.
    await expectFailed(await lookup());
    expect(spies.report.mock.calls).toEqual([
      [expect.objectContaining({ message: expect.stringMatching(/^live: .* read refused$/) }), "ingest-nodes.live-session", { nodeId: NODE_A, sessionId: WIRE_ID }],
    ]);
    // Not a miss either.
    spies.report.mockClear();
    spies.session.mockResolvedValue(null);
    expect(await misses(60)).toEqual([404]);
    expect(reports()).toEqual([]);
  });

  it("the secret, which stays out of the answer and the report", async () => {
    row!.secret_tag = Buffer.alloc(16).toString("base64");
    const res = await lookup();
    expect(await res.clone().text()).not.toContain(SECRET);
    await expectFailed(res);
    expect(JSON.stringify(spies.report.mock.calls.map(([err, ...rest]) => [String(err), ...rest]))).not.toContain(SECRET);
  });
});

describe("ids the node has no session for", () => {
  it("get the same answer as a revoked one, so the node drops them", async () => {
    await expectRevoked(await lookup(unknownId(0)));
    expect(spies.report).not.toHaveBeenCalled();
  });

  it("aren't looked up when they can't be one", async () => {
    for (const id of ["9F3C2A71E04B5D18", "9f3c2a71e04b5d1", "9f3c2a71e04b5d18a", "0000000000000000", "not-hex-at-all!!"]) {
      await expectRevoked(await lookup(id));
    }
    expect(spies.session).not.toHaveBeenCalled();
  });

  it("are reported from the 61st in 10 minutes from the first one; the answer stays the same", async () => {
    expect(await misses(60)).toEqual([404]);
    expect(reports()).toEqual([]);
    for (const ms of [0, 270_500, 10 * MINUTE - 999]) {
      after(ms);
      await expectRevoked(await lookup(unknownId(60)));
    }
    expect(reports()).toEqual([missReport(NODE_A)]);
    // The ones over the limit didn't make it longer.
    after(10 * MINUTE);
    expect(await misses(60)).toEqual([404]);
    expect(reports()).toHaveLength(1);
    await expectRevoked(await lookup(unknownId(60)));
    expect(reports()).toHaveLength(2);
  });

  it("count when they can't be one, and when the session is bound to another node", async () => {
    row!.node_id = NODE_B;
    for (let i = 0; i < 30; i++) await expectRevoked(await lookup("nope"));
    for (let i = 0; i < 30; i++) await expectRevoked(await lookup());
    expect(reports()).toEqual([]);
    await expectRevoked(await lookup());
    expect(reports()).toEqual([missReport(NODE_A)]);
    expect(await statusOf(WIRE_ID, KEY_OF_B)).toBe(200);
  });

  it("never get in the way of a session the node may serve, or of another node", async () => {
    await misses(61);
    for (let i = 0; i < 10; i++) expect(await statusOf()).toBe(200);
    expect(await misses(60, KEY_OF_B)).toEqual([404]);
    expect(reports()).toEqual([missReport(NODE_A)]);
  });

  it("are all counted when they come at once, and served ones among them aren't", async () => {
    // All of them wait at the read together.
    const gate = Promise.withResolvers<void>();
    const read = spies.session.getMockImplementation()!;
    spies.session.mockImplementation(async (...args) => {
      await gate.promise;
      return read(...args);
    });
    const isServed = (i: number) => i % 4 === 3;
    const pending = Array.from({ length: 80 }, (_, i) => lookup(isServed(i) ? WIRE_ID : unknownId(i)));
    while (spies.session.mock.calls.length < 80) await Bun.sleep(1);
    gate.resolve();
    const answers = await Promise.all(pending);
    expect(answers.map((res) => res.status)).toEqual(answers.map((_, i) => (isServed(i) ? 200 : 404)));
    // 60 of them: the next one is over the limit.
    expect(reports()).toEqual([]);
    await misses(1);
    expect(reports()).toEqual([missReport(NODE_A)]);
  });

  it("over the limit are reported once per node and 10 minutes, with the node only", async () => {
    await misses(60);
    expect(spies.report).not.toHaveBeenCalled();
    await misses(5);
    await lookup("nope");
    await misses(62, KEY_OF_B);
    after(10 * MINUTE);
    await misses(62);
    expect(reports()).toEqual([missReport(NODE_A), missReport(NODE_B), missReport(NODE_A)]);
  });
});

describe("the load limit", () => {
  it("lets 100 lookups through at once and 30 more a second, valid ones included", async () => {
    for (let i = 0; i < 100; i++) expect(await statusOf()).toBe(200);
    expect(await expectTooMany(await lookup())).toBe(1);
    expect(await statusOf(WIRE_ID, KEY_OF_B)).toBe(404); // its own limit
    after(1000);
    for (let i = 0; i < 30; i++) expect(await statusOf()).toBe(200);
    await expectTooMany(await lookup());
  });

  it("comes before the database, and what it refuses isn't an unknown id", async () => {
    await misses(50);
    for (let i = 0; i < 50; i++) await lookup();
    spies.session.mockClear();
    for (let i = 0; i < 20; i++) await expectTooMany(await lookup(unknownId(i)));
    expect(spies.session).not.toHaveBeenCalled();
    after(1000);
    expect(await misses(10)).toEqual([404]);
    expect(reports()).toEqual([]);
    await misses(1);
    expect(reports()).toEqual([missReport(NODE_A)]);
  });
});
