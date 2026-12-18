import { afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";

const NODE_A_KEY = `ingest-test-node-a-${randomBytes(8).toString("hex")}`;
const NODE_B_KEY = `ingest-test-node-b-${randomBytes(8).toString("hex")}`;
const NODE_A = "aaaaaaaa-0000-4000-8000-000000000001";
const NODE_B = "bbbbbbbb-0000-4000-8000-000000000002";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const nodeByKeyHash = new Map([
  [hash(NODE_A_KEY), NODE_A],
  [hash(NODE_B_KEY), NODE_B],
]);

const USER = "0e0e0000-0000-4000-8000-000000000001";
const KEY_ID = "4e440000-0000-4000-8000-000000000001";

type SessionRow = {
  id: string;
  user_id: string;
  node_id: string;
  key_id: string;
  protocol: string;
  live_session_id?: string | null;
  ended_at: string | null;
  last_bitrate_kbps: number | null;
};
let sessions: Map<string, SessionRow>;
// StreamWizard Live sessions by wire id, as the node lookup reads them.
const WIRE_ID = "9f3c2a71e04b5d18";
const LIVE_ID = "11110000-0000-4000-8000-000000000001";
let liveRows: Map<string, Record<string, unknown>>;
let statsInserted: Record<string, unknown>[];
let registered: unknown[];
let unregistered: string[];
let broadcasts: { userId: string; type: string; payload: unknown }[];
let registerFails: boolean;
let nextId: number;
let deletedNodes: Set<string>;
/** While set, every live session read throws, as a failed database read does. */
let liveReadFails: boolean;
/** Inserts the unique index refused. */
let conflicts: number;
/** While set, ending a node's open rows fails as a database error does. */
let endOpenFails: boolean;
/** Stream key ids turned off or rotated away. */
let inactiveKeys: Set<string>;
let stateReadFails: boolean;
let reports: { context: string; message: string; extra?: Record<string, unknown> }[];
/** The SRT passphrase of "good-key" (SWIRL-502). */
let passphrase: string | null;

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (error: unknown, context: string, extra?: Record<string, unknown>) => {
    reports.push({ context, message: error instanceof Error ? error.message : String(error), extra });
  },
}));
mock.module("@/env", () => ({
  env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: "ws://ws.test" },
}));
// Spread the real exports: bun shares module mocks across test files.
const realNodeQueries = await import("@repo/supabase/queries/ingest/nodes");
mock.module("@repo/supabase/queries/ingest/nodes", () => ({
  ...realNodeQueries,
  lookupIngestNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
  getIngestNodeById: async (_c: unknown, id: string) => (deletedNodes.has(id) ? null : { id, status: "linked" }),
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  getStreamKeyOwner: async (_c: unknown, key: string) => {
    if (key === "db-down") throw new Error("connection refused");
    return key === "good-key" ? { user_id: USER, key_id: KEY_ID, label: "Camera 1", srt_passphrase: passphrase } : null;
  },
  touchStreamKey: async () => {},
  getOutputKeysForKey: async () => ({ data: [{ output_key: "out-1" }, { output_key: "out-2" }], error: null }),
  insertIngestSession: async (_c: unknown, row: Omit<SessionRow, "id" | "ended_at" | "last_bitrate_kbps">) => {
    // The partial unique index: one open row per live session and node.
    const open = (s: SessionRow) => s.live_session_id === row.live_session_id && s.node_id === row.node_id && !s.ended_at;
    if (row.live_session_id && [...sessions.values()].some(open)) {
      conflicts++;
      return { data: null, error: { code: "23505" } };
    }
    const id = `5e550000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
    sessions.set(id, { ...row, id, ended_at: null, last_bitrate_kbps: null });
    return { data: { id }, error: null };
  },
  endOpenIngestSessionsForLiveSession: async (_c: unknown, liveSessionId: string, nodeId: string) => {
    const open = [...sessions.values()].filter((s) => s.live_session_id === liveSessionId && s.node_id === nodeId && !s.ended_at);
    for (const s of open) s.ended_at = "now";
    return { data: open.map((s) => ({ id: s.id, user_id: s.user_id, node_id: s.node_id })), error: null };
  },
  endOpenIngestSessionsForNode: async (_c: unknown, nodeId: string) => {
    if (endOpenFails) return { data: null, error: { message: "connection refused" } };
    const open = [...sessions.values()].filter((s) => s.node_id === nodeId && !s.ended_at);
    for (const s of open) s.ended_at = "now";
    return { data: open.map((s) => ({ id: s.id, user_id: s.user_id, node_id: s.node_id })), error: null };
  },
  endIngestSession: async (_c: unknown, id: string, nodeId: string, bitrate: number | null) => {
    const row = sessions.get(id);
    if (!row || row.node_id !== nodeId) return null;
    if (row.ended_at) return { user_id: row.user_id, endedNow: false };
    Object.assign(row, { ended_at: "now", last_bitrate_kbps: bitrate });
    return { user_id: row.user_id, endedNow: true };
  },
  getIngestSessionStateForNode: async (_c: unknown, id: string, nodeId: string) => {
    if (stateReadFails) throw new Error("connection refused");
    const row = sessions.get(id);
    if (!row || row.node_id !== nodeId) return null;
    return {
      user_id: row.user_id,
      key_id: row.key_id,
      ended_at: row.ended_at,
      key_is_active: !inactiveKeys.has(row.key_id),
      srt_passphrase: passphrase,
    };
  },
  getIngestSessionOwnersForNode: async (_c: unknown, ids: string[], nodeId: string) =>
    new Map(ids.flatMap((id) => (sessions.get(id)?.node_id === nodeId ? [[id, sessions.get(id)!.user_id]] : []))),
  insertIngestSessionStatsBatch: async (_c: unknown, rows: Record<string, unknown>[]) => {
    statsInserted.push(...rows);
    return { error: null };
  },
}));
const realLive = await import("@repo/supabase/queries/ingest/live-sessions");
mock.module("@repo/supabase/queries/ingest/live-sessions", () => ({
  ...realLive,
  getLiveSessionByWireId: async (_c: unknown, wireId: string) => {
    if (liveReadFails) throw new Error("connection reset");
    return liveRows.get(wireId) ?? null;
  },
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  userHasActiveSubscription: async (_c: unknown, user: string) => user === USER,
}));
const realWsClient = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realWsClient,
  registerIngestSession: async (session: unknown) => {
    registered.push(session);
    return registerFails ? { ok: false, reason: "network", error: new Error("down") } : { ok: true };
  },
  endIngestSessionOnWs: async (id: string) => {
    unregistered.push(id);
    return { ok: true };
  },
  broadcastToUser: async (userId: string, type: string, payload: unknown) => {
    broadcasts.push({ userId, type, payload });
    return { ok: true };
  },
}));

let app: Hono;
let service: typeof import("@repo/service-token");
let resetKeyFailures: () => void;
let publicKey: Record<string, unknown>;

beforeAll(async () => {
  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  ({ resetKeyFailures } = await import("./sessions"));
  service = await import("@repo/service-token");
  app = new Hono();
  app.route("/api/ingest-nodes", ingestNodeRoutes);

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const pub = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(pub);
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ ...(await exportJWK(pair.privateKey)), kid, alg: "EdDSA", svc: "rest-api" });
  publicKey = { ...pub, kid, alg: "EdDSA", svc: "rest-api" };
});

beforeEach(async () => {
  sessions = new Map();
  liveRows = new Map([
    [
      WIRE_ID,
      {
        id: LIVE_ID,
        wire_id: WIRE_ID,
        user_id: USER,
        key_id: KEY_ID,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        ended_at: null,
        revoked_at: null,
        key_is_active: true,
        key_label: "Phone",
      },
    ],
  ]);
  statsInserted = [];
  registered = [];
  unregistered = [];
  broadcasts = [];
  registerFails = false;
  nextId = 0;
  deletedNodes = new Set();
  liveReadFails = false;
  conflicts = 0;
  endOpenFails = false;
  inactiveKeys = new Set();
  stateReadFails = false;
  reports = [];
  passphrase = null;
  resetKeyFailures();
  service.resetSigningKey();
  const { env } = await import("@/env");
  (env as Record<string, unknown>).WS_SERVER_URL = "ws://ws.test";
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const post = (path: string, body: unknown, key: string | null = NODE_A_KEY) =>
  app.request(`/api/ingest-nodes${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  });
const open = (key = NODE_A_KEY) => post("/sessions", { protocol: "srt", stream_key: "good-key", remote_ip: "10.0.0.1" }, key);

describe("POST /sessions", () => {
  it("opens a session on the calling node and registers it with ws-server", async () => {
    const res = await open();
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown> & { session_id: string };
    expect(body).toEqual({
      session_id: body.session_id,
      user_id: USER,
      stream_key_id: KEY_ID,
      label: "Camera 1",
      output_keys: ["out-1", "out-2"],
      srt_passphrase: null,
    });
    expect(sessions.get(body.session_id)!.node_id).toBe(NODE_A);
    expect(registered).toEqual([{ session_id: body.session_id, user_id: USER, node_id: NODE_A, stream_key_id: KEY_ID, label: "Camera 1" }]);
  });

  it("carries the key's SRT passphrase (SWIRL-502) and never reports it", async () => {
    passphrase = "Secret-pass-123";
    const body = (await (await open()).json()) as Record<string, unknown>;
    expect(body.srt_passphrase).toBe("Secret-pass-123");
    expect(JSON.stringify(reports)).not.toContain("Secret-pass-123");
  });

  it("an unknown key gets 403 and opens nothing", async () => {
    const res = await post("/sessions", { protocol: "srt", stream_key: "nope" });
    expect(res.status).toBe(403);
    expect(sessions.size).toBe(0);
  });

  it("a failed ws-server registration doesn't fail the open", async () => {
    registerFails = true;
    expect((await open()).status).toBe(201);
  });

  it("a database error answers 500 and opens nothing", async () => {
    expect((await post("/sessions", { protocol: "srt", stream_key: "db-down" })).status).toBe(500);
    expect(sessions.size).toBe(0);
  });

  it("needs a node API key and a valid body", async () => {
    expect((await post("/sessions", { protocol: "srt", stream_key: "good-key" }, null)).status).toBe(401);
    expect((await post("/sessions", { protocol: "webrtc", stream_key: "good-key" })).status).toBe(400);
  });
});

// SWIRL-324 (found in SWIRL-181): the miss limit must never refuse a valid
// key. These are the SWIRL-181 repro cases, flipped to the fixed behaviour.
describe("POST /sessions: stream key miss limit", () => {
  const MIN = 60_000;
  const T0 = new Date("2026-12-02T00:00:00Z").getTime();
  const at = (ms: number) => setSystemTime(new Date(ms));
  const junk = (i: number | string, key = NODE_A_KEY) =>
    post("/sessions", { protocol: "srt", stream_key: `junk-${i}` }, key);
  /** 30 misses fill the window, the 31st is refused. */
  const lockOut = async (tag: string | number = "") => {
    for (let i = 0; i < 30; i++) expect((await junk(`${tag}-${i}`)).status).toBe(403);
    expect((await junk(`${tag}-over`)).status).toBe(429);
  };

  beforeEach(() => at(T0));
  afterEach(() => setSystemTime());

  it("after 30 misses a miss gets 429, a valid key still 201, other nodes are not affected", async () => {
    await lockOut();
    const refused = await junk("body");
    expect(refused.status).toBe(429);
    // ingest-control maps only this code to a refused key; any other 429 stays an error.
    expect(await refused.json()).toEqual({ error: "Too many invalid stream keys", code: "key_miss_limit" });
    expect((await open()).status).toBe(201);
    expect((await junk("more")).status).toBe(429);
    expect((await junk("b", NODE_B_KEY)).status).toBe(403);
  });

  it("valid keys are never counted: 40 opens then 30 misses still fit the limit", async () => {
    for (let i = 0; i < 40; i++) expect((await open()).status).toBe(201);
    await lockOut();
  });

  it("over the limit a miss is not counted and does not extend the window", async () => {
    await lockOut();
    at(T0 + 10 * MIN - 1);
    expect((await junk("late")).status).toBe(429);
    at(T0 + 10 * MIN); // 10 min after the FIRST miss, refusals included
    expect((await junk("next-window")).status).toBe(403);
  });

  it("spread-out typos on a busy node (one an hour for 2 days, a valid key every 5 min) refuse nothing", async () => {
    let typos = 0;
    for (let t = 0; t <= 48 * 60 * MIN; t += 5 * MIN) {
      at(T0 + t);
      if (t % (60 * MIN) === 0) expect((await junk(typos++)).status).toBe(403);
      else expect((await open()).status).toBe(201);
    }
    expect(typos).toBe(49);
    expect(reports).toHaveLength(0);
  });

  for (const retrySec of [2, 10, 60, 599, 601]) {
    it(`a valid key retrying every ${retrySec}s for 24 h is served, the node kept over its limit`, async () => {
      let windowEnd = 0;
      let served = 0;
      for (let t = retrySec * 1000; t <= 24 * 60 * MIN; t += retrySec * 1000) {
        at(T0 + t);
        // An attacker refills the miss window as soon as the last one ends.
        if (t >= windowEnd) {
          windowEnd = t + 10 * MIN;
          await lockOut(t);
        }
        const status = (await open()).status;
        if (status !== 201) throw new Error(`refused (${status}) at t=${t / 1000}s`);
        served++;
      }
      expect(served).toBe(Math.floor((24 * 3600) / retrySec));
    });
  }

  it("attacker upkeep: one junk key every 9 min 59 s no longer keeps the node locked", async () => {
    await lockOut();
    at(T0 + 10 * MIN - 1000);
    expect((await junk("upkeep-1")).status).toBe(429); // same window: refused, not counted
    for (let n = 2; n <= 6 * 24; n++) {
      at(T0 + n * (10 * MIN - 1000));
      expect((await junk(`upkeep-${n}`)).status).toBe(403); // each one starts or fills a new window
    }
    expect((await open()).status).toBe(201);
  });

  it("one streamer whose plan lapsed, retrying every 2 s, refuses only himself", async () => {
    const lapsed = () => post("/sessions", { protocol: "srt", stream_key: "lapsed-plan-key" });
    const statuses: number[] = [];
    for (let t = 0; t < 10 * MIN; t += 2000) {
      at(T0 + t);
      statuses.push((await lapsed()).status);
      expect((await open()).status).toBe(201);
    }
    expect(statuses.slice(0, 30).every((s) => s === 403)).toBe(true);
    expect(statuses.slice(30).every((s) => s === 429)).toBe(true);
    at(T0 + 10 * MIN);
    expect((await lapsed()).status).toBe(403); // a new window
  });

  it("parallel misses can't slip past the limit, parallel valid keys are all served", async () => {
    const results = await Promise.all([
      ...Array.from({ length: 40 }, (_, i) => junk(i)),
      ...Array.from({ length: 10 }, () => open()),
    ]);
    const count = (status: number) => results.filter((r) => r.status === status).length;
    expect([count(201), count(403), count(429)]).toEqual([10, 30, 10]);
  });

  it("a database error answers 500, is reported and is not counted", async () => {
    for (let i = 0; i < 40; i++) {
      expect((await post("/sessions", { protocol: "srt", stream_key: "db-down" })).status).toBe(500);
    }
    expect(reports).toHaveLength(40);
    expect(reports[0]).toEqual({
      context: "ingest-nodes.open-session",
      message: "connection refused",
      extra: { node_id: NODE_A },
    });
    await lockOut();
    // ... and is not a miss over the limit either: still 500, not 429.
    expect((await post("/sessions", { protocol: "srt", stream_key: "db-down" })).status).toBe(500);
  });

  it("reports once per node and window, with the node id only", async () => {
    await lockOut(1);
    for (let i = 0; i < 5; i++) await junk(`again-${i}`);
    expect(reports).toEqual([
      {
        context: "ingest-sessions.key-miss-limit",
        message: "ingest node over its stream key miss limit",
        extra: { node_id: NODE_A },
      },
    ]);
    for (let i = 0; i < 31; i++) await junk(`b-${i}`, NODE_B_KEY);
    expect(reports.map((r) => r.extra)).toEqual([{ node_id: NODE_A }, { node_id: NODE_B }]);
    at(T0 + 10 * MIN);
    await lockOut(2);
    expect(reports.map((r) => r.extra)).toEqual([{ node_id: NODE_A }, { node_id: NODE_B }, { node_id: NODE_A }]);
  });
});

describe("POST /sessions for a StreamWizard Live session", () => {
  const openLive = (key = NODE_A_KEY, wireId = WIRE_ID) =>
    post("/sessions", { protocol: "swl", live_session_id: wireId, remote_ip: "10.0.0.2" }, key);

  it("opens an swl row with the live session's owner, key and label; no SRT passphrase", async () => {
    passphrase = "Secret-pass-123";
    const res = await openLive();
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown> & { session_id: string };
    expect(body).toEqual({
      session_id: body.session_id,
      user_id: USER,
      stream_key_id: KEY_ID,
      label: "Phone",
      output_keys: ["out-1", "out-2"],
      srt_passphrase: null,
    });
    expect(sessions.get(body.session_id)).toMatchObject({ protocol: "swl", live_session_id: LIVE_ID, node_id: NODE_A });
    expect(registered).toEqual([{ session_id: body.session_id, user_id: USER, node_id: NODE_A, stream_key_id: KEY_ID, label: "Phone" }]);
  });

  it("a retried authorize ends the node's open row first, so no orphan is left", async () => {
    const first = ((await (await openLive()).json()) as { session_id: string }).session_id;
    const res = await openLive();
    expect(res.status).toBe(201);
    const second = ((await res.json()) as { session_id: string }).session_id;
    await settle();
    expect(sessions.get(first)!.ended_at).not.toBeNull();
    expect(sessions.get(second)!.ended_at).toBeNull();
    expect(unregistered).toEqual([first]);
    expect(broadcasts).toEqual([
      { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id: first, node_id: NODE_A } },
    ]);
  });

  it("another node's open row of the live session is left alone", async () => {
    const theirs = ((await (await openLive(NODE_B_KEY)).json()) as { session_id: string }).session_id;
    const res = await openLive();
    expect(res.status).toBe(201);
    const mine = ((await res.json()) as { session_id: string }).session_id;
    await settle();
    expect(sessions.get(theirs)!.ended_at).toBeNull();
    expect(sessions.get(mine)).toMatchObject({ node_id: NODE_A, ended_at: null });
    expect(unregistered).toEqual([]);
    expect(broadcasts).toEqual([]);
  });

  it("two authorizes at once both answer normally and leave one open row", async () => {
    const [a, b] = await Promise.all([openLive(), openLive()]);
    expect([a.status, b.status]).toEqual([201, 201]);
    // The race happened: the index refused one insert, which ended the other
    // row and inserted again.
    expect(conflicts).toBe(1);
    const open = [...sessions.values()].filter((s) => s.live_session_id === LIVE_ID && !s.ended_at);
    expect(open).toHaveLength(1);
    expect(sessions.size).toBe(2);
  });

  it("a failed read never counts toward the limit: the node keeps being served", async () => {
    liveReadFails = true;
    for (let i = 0; i < 40; i++) expect((await openLive()).status).toBe(500);
    expect(reports).toHaveLength(40);
    expect(new Set(reports.map((r) => r.context))).toEqual(new Set(["ingest-nodes.open-session"]));
    liveReadFails = false;
    expect((await openLive()).status).toBe(201);
    // And it left no miss behind: 30 unknown ids still fit under the limit.
    for (let i = 0; i < 30; i++) expect((await openLive(NODE_A_KEY, `00000000000002${String(i).padStart(2, "0")}`)).status).toBe(403);
    expect((await openLive(NODE_A_KEY, "00000000000003ff")).status).toBe(429);
  });

  it("an unknown, ended, revoked or expired live session gets 403 and opens nothing", async () => {
    await expect(openLive(NODE_A_KEY, "00000000000000ff")).resolves.toHaveProperty("status", 403);
    const row = liveRows.get(WIRE_ID)!;
    for (const change of [
      { ended_at: "2026-12-01T00:00:00Z" },
      { revoked_at: "2026-12-01T00:00:00Z" },
      { expires_at: new Date(Date.now() - 1000).toISOString() },
      { key_is_active: false },
      { user_id: "0e0e0000-0000-4000-8000-0000000000ff" }, // no plan
      { node_id: NODE_B }, // bound to another node (SWIRL-418)
    ]) {
      liveRows.set(WIRE_ID, { ...row, ...change });
      expect((await openLive()).status).toBe(403);
    }
    expect(sessions.size).toBe(0);
  });

  it("a live session bound to the calling node is served", async () => {
    liveRows.set(WIRE_ID, { ...liveRows.get(WIRE_ID)!, node_id: NODE_A });
    expect((await openLive()).status).toBe(201);
  });

  it("unknown live sessions count against the node like bad keys, a valid one is still served", async () => {
    for (let i = 0; i < 30; i++) await openLive(NODE_A_KEY, `00000000000001${String(i).padStart(2, "0")}`);
    expect((await openLive(NODE_A_KEY, "00000000000001ff")).status).toBe(429);
    expect((await post("/sessions", { protocol: "srt", stream_key: "junk" })).status).toBe(429);
    expect((await openLive()).status).toBe(201);
    expect((await openLive(NODE_B_KEY, "00000000000001fe")).status).toBe(403);
  });

  it("each protocol takes only its own credential", async () => {
    for (const body of [
      { protocol: "swl", stream_key: "good-key" },
      { protocol: "swl", live_session_id: "9F3C2A71E04B5D18" },
      { protocol: "swl", live_session_id: "0000000000000000" },
      { protocol: "srt", live_session_id: WIRE_ID },
    ]) {
      expect((await post("/sessions", body)).status).toBe(400);
    }
  });

  it("an swl session ends and takes swl stats rows", async () => {
    const { session_id } = (await (await openLive()).json()) as { session_id: string };
    const res = await post("/session-stats", { rows: [{ session_id, protocol: "swl", recorded_at: "2026-12-02T10:00:00.000Z", kbps: 630 }] });
    expect(await res.json()).toEqual({ ok: true, inserted: 1 });
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 630 })).status).toBe(200);
    expect(sessions.get(session_id)!.ended_at).not.toBeNull();
  });
});

describe("POST /sessions/:id/end", () => {
  it("ends the node's own session, unregisters it and tells the auto-switcher", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 4500.4 })).status).toBe(200);
    await settle();
    expect(sessions.get(session_id)!.last_bitrate_kbps).toBe(4500);
    expect(unregistered).toEqual([session_id]);
    expect(broadcasts).toEqual([
      { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id, node_id: NODE_A } },
    ]);
  });

  it("forwards the node's end reason; an unknown one is dropped, not refused (SWIRL-485)", async () => {
    for (const reason of ["stopped", "idle", "expired", "replaced"]) {
      broadcasts = [];
      const { session_id } = (await (await open()).json()) as { session_id: string };
      expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 100, reason })).status).toBe(200);
      await settle();
      expect(broadcasts).toEqual([
        { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id, node_id: NODE_A, reason } },
      ]);
    }
    broadcasts = [];
    const { session_id } = (await (await open()).json()) as { session_id: string };
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 100, reason: "exploded" })).status).toBe(200);
    await settle();
    expect(sessions.get(session_id)!.ended_at).not.toBeNull();
    expect(broadcasts).toEqual([
      { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id, node_id: NODE_A } },
    ]);
  });

  it("is idempotent: a second end changes nothing and doesn't broadcast again", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 100 });
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 999 })).status).toBe(200);
    await settle();
    expect(sessions.get(session_id)!.last_bitrate_kbps).toBe(100);
    expect(broadcasts).toHaveLength(1);
  });

  it("another node's session gets the same 404 as a missing one", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: null }, NODE_B_KEY)).status).toBe(404);
    expect((await post("/sessions/5e550000-0000-4000-8000-0000000000ff/end", { last_bitrate_kbps: null })).status).toBe(404);
    expect((await post("/sessions/not-a-uuid/end", { last_bitrate_kbps: null })).status).toBe(404);
    expect(sessions.get(session_id)!.ended_at).toBeNull();
  });
});

describe("GET /sessions/:id (SWIRL-457 re-check)", () => {
  const check = (id: string, key: string | null = NODE_A_KEY) =>
    app.request(`/api/ingest-nodes/sessions/${id}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
  const openId = async () => ((await (await open()).json()) as { session_id: string }).session_id;

  it("an open session on an active key answers 200 with the output keys, never cached", async () => {
    const res = await check(await openId());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ output_keys: ["out-1", "out-2"], srt_passphrase: null });
  });

  it("answers the key's current SRT passphrase, so a change shows up (SWIRL-502)", async () => {
    const id = await openId();
    passphrase = "Changed-pass-456";
    expect(await (await check(id)).json()).toEqual({ output_keys: ["out-1", "out-2"], srt_passphrase: "Changed-pass-456" });
  });

  it("404 once the session ended, its key is off, or the plan is gone", async () => {
    const ended = await openId();
    sessions.get(ended)!.ended_at = "now";
    const endedRes = await check(ended);
    expect(endedRes.status).toBe(404);
    expect(await endedRes.json()).toEqual({ error: "Session not found", revoked: true });

    const keyOff = await openId();
    inactiveKeys.add(KEY_ID);
    expect((await check(keyOff)).status).toBe(404);
    inactiveKeys.clear();

    const lapsed = await openId();
    sessions.get(lapsed)!.user_id = "0e0e0000-0000-4000-8000-00000000dead";
    const res = await check(lapsed);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Session not found", revoked: true });
  });

  it("404 for an unknown id, a malformed id and another node's session", async () => {
    for (const res of [
      await check("5e550000-0000-4000-8000-0000000000ff"),
      await check("not-a-uuid"),
      await check(await openId(), NODE_B_KEY),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Session not found", revoked: true });
    }
  });

  it("a database error answers 500 and is reported without keys", async () => {
    const id = await openId();
    stateReadFails = true;
    expect((await check(id)).status).toBe(500);
    expect(reports.map((r) => r.context)).toContain("ingest-nodes.check-session");
  });

  it("needs a node API key; over the node's request rate it answers 429 with Retry-After", async () => {
    expect((await check(await openId(), null)).status).toBe(401);
    const id = await openId();
    const answers = await Promise.all(Array.from({ length: 101 }, () => check(id)));
    const limited = answers.filter((r) => r.status === 429);
    expect(limited.length).toBeGreaterThan(0);
    expect(Number(limited[0]!.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("POST /srt-passphrase (SWIRL-502)", () => {
  const lookup = (body: unknown, key: string | null = NODE_A_KEY) => post("/srt-passphrase", body, key);

  it("answers a valid key's passphrase, or null, never cached; opens nothing, touches nothing", async () => {
    const none = await lookup({ stream_key: "good-key" });
    expect(none.status).toBe(200);
    expect(none.headers.get("Cache-Control")).toBe("no-store");
    expect(await none.json()).toEqual({ srt_passphrase: null });

    passphrase = "Secret-pass-123";
    expect(await (await lookup({ stream_key: "good-key" })).json()).toEqual({ srt_passphrase: "Secret-pass-123" });
    expect(sessions.size).toBe(0);
    expect(registered).toEqual([]);
  });

  it("an unknown key gets 403", async () => {
    const res = await lookup({ stream_key: "nope" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Invalid stream key" });
  });

  it("misses count in the open's miss limit: 429 key_miss_limit after 30, shared both ways", async () => {
    for (let i = 0; i < 15; i++) expect((await lookup({ stream_key: `junk-l-${i}` })).status).toBe(403);
    for (let i = 0; i < 15; i++) expect((await post("/sessions", { protocol: "srt", stream_key: `junk-o-${i}` })).status).toBe(403);
    const refused = await lookup({ stream_key: "junk-over" });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many invalid stream keys", code: "key_miss_limit" });
    expect((await post("/sessions", { protocol: "srt", stream_key: "junk-over" })).status).toBe(429);
    // A valid key is always served.
    expect((await lookup({ stream_key: "good-key" })).status).toBe(200);
    expect((await lookup({ stream_key: "nope" }, NODE_B_KEY)).status).toBe(403);
  });

  it("a database error answers 500, is reported without the key and is not counted", async () => {
    expect((await lookup({ stream_key: "db-down" })).status).toBe(500);
    expect(reports.map((r) => r.context)).toEqual(["ingest-nodes.srt-passphrase"]);
    expect(JSON.stringify(reports)).not.toContain("db-down");
    for (let i = 0; i < 30; i++) expect((await lookup({ stream_key: `junk-${i}` })).status).toBe(403);
  });

  it("needs a node API key and a stream key in the body", async () => {
    expect((await lookup({ stream_key: "good-key" }, null)).status).toBe(401);
    expect((await lookup({})).status).toBe(400);
    expect((await lookup({ stream_key: "" })).status).toBe(400);
    expect((await lookup({ stream_key: "x".repeat(257) })).status).toBe(400);
  });
});

describe("POST /me/sessions/end-open", () => {
  it("ends only the calling node's open rows, announces each and returns the count", async () => {
    const a1 = ((await (await open()).json()) as { session_id: string }).session_id;
    const a2 = ((await (await open()).json()) as { session_id: string }).session_id;
    const done = ((await (await open()).json()) as { session_id: string }).session_id;
    const b = ((await (await open(NODE_B_KEY)).json()) as { session_id: string }).session_id;
    await post(`/sessions/${done}/end`, { last_bitrate_kbps: 100 });
    await settle();
    unregistered = [];
    broadcasts = [];

    const res = await post("/me/sessions/end-open", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ended: 2 });
    await settle();
    expect(sessions.get(a1)!.ended_at).not.toBeNull();
    expect(sessions.get(a2)!.ended_at).not.toBeNull();
    expect(sessions.get(a1)!.last_bitrate_kbps).toBeNull();
    expect(sessions.get(done)!.last_bitrate_kbps).toBe(100);
    expect(sessions.get(b)!.ended_at).toBeNull();
    expect(unregistered.sort()).toEqual([a1, a2].sort());
    expect(broadcasts).toHaveLength(2);
    for (const id of [a1, a2]) {
      expect(broadcasts).toContainEqual({
        userId: USER,
        type: "streamwizard.ingest_session_ended",
        payload: { session_id: id, node_id: NODE_A },
      });
    }
  });

  it("no open rows answers { ended: 0 }, with or without a body", async () => {
    const res = await app.request("/api/ingest-nodes/me/sessions/end-open", {
      method: "POST",
      headers: { Authorization: `Bearer ${NODE_A_KEY}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ended: 0 });
    expect(broadcasts).toEqual([]);
  });

  it("a database error answers 500 and is reported", async () => {
    endOpenFails = true;
    const res = await post("/me/sessions/end-open", {});
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not end the open sessions" });
    expect(reports.map((r) => r.context)).toEqual(["ingest-nodes.end-open-sessions"]);
  });

  it("needs a node API key", async () => {
    await open();
    expect((await post("/me/sessions/end-open", {}, null)).status).toBe(401);
    expect([...sessions.values()].every((s) => s.ended_at === null)).toBe(true);
  });
});

describe("POST /session-stats", () => {
  it("keeps rows for the node's own sessions, fills user_id, drops the rest", async () => {
    const { session_id: mine } = (await (await open()).json()) as { session_id: string };
    const { session_id: theirs } = (await (await open(NODE_B_KEY)).json()) as { session_id: string };
    const row = (session_id: string, at: string) => ({ session_id, protocol: "srt", recorded_at: at, kbps: 4000 });
    const res = await post("/session-stats", {
      rows: [
        row(mine, "2026-11-02T10:00:00.000Z"),
        row(theirs, "2026-11-02T10:00:00.000Z"),
        row("5e550000-0000-4000-8000-0000000000ff", "2026-11-02T10:00:00.000Z"),
        row(mine, "2026-11-02T10:00:10.000Z"),
      ],
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, inserted: 2 });
    expect(statsInserted.map((r) => [r.session_id, r.user_id])).toEqual([
      [mine, USER],
      [mine, USER],
    ]);
  });

  it("stores a 30 s batch of 1 s samples as one row per 10 s", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    const rows = Array.from({ length: 30 }, (_, i) => ({
      session_id,
      protocol: "srt",
      recorded_at: new Date(Date.UTC(2026, 10, 2, 10, 0, 29 - i)).toISOString(), // newest first: order must not matter
      kbps: 29 - i < 10 ? 1000 : 3000,
      rtt_ms: 29 - i === 4 ? 250 : 40,
      pkt_recv_loss: 1,
      pkt_recv_loss_total: 29 - i + 1,
      byte_recv_total: (29 - i + 1) * 100,
      mbps_bandwidth: null,
    }));
    const res = await post("/session-stats", { rows });
    expect(await res.json()).toEqual({ ok: true, inserted: 3 });
    expect(statsInserted.map((r) => r.recorded_at)).toEqual([
      "2026-11-02T10:00:09.000Z",
      "2026-11-02T10:00:19.000Z",
      "2026-11-02T10:00:29.000Z",
    ]);
    expect(statsInserted[0]).toMatchObject({
      user_id: USER,
      kbps: 1000,
      rtt_ms: 250,
      pkt_recv_loss: 10,
      pkt_recv_loss_total: 10,
      byte_recv_total: 1000,
      mbps_bandwidth: null,
      mbps_recv_rate: null,
    });
    expect(statsInserted[2]).toMatchObject({ kbps: 3000, rtt_ms: 40, pkt_recv_loss_total: 30 });
  });

  it("a batch off the 10 s grid still gives 3 rows; missing fields don't count", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    const rows = Array.from({ length: 30 }, (_, i) => ({
      session_id,
      protocol: "srt",
      recorded_at: new Date(Date.UTC(2026, 10, 2, 10, 0, 5 + i)).toISOString(),
      kbps: 2000,
      ...(i % 2 === 0 ? { pkt_recv_drop: 2, byte_recv_total: i * 10 } : { pkt_recv_drop: null }),
    }));
    expect(await (await post("/session-stats", { rows })).json()).toEqual({ ok: true, inserted: 3 });
    expect(statsInserted.map((r) => r.recorded_at)).toEqual([
      "2026-11-02T10:00:14.000Z",
      "2026-11-02T10:00:24.000Z",
      "2026-11-02T10:00:34.000Z",
    ]);
    // Samples 0..9: drop on the even ones (5 × 2), the last byte total from sample 8.
    expect(statsInserted[0]).toMatchObject({ kbps: 2000, pkt_recv_drop: 10, byte_recv_total: 80, pkt_recv_loss: null });
  });

  it("accepts rows for a session that already ended", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: null });
    const res = await post("/session-stats", { rows: [{ session_id, protocol: "srt", recorded_at: "2026-11-02T10:00:00.000Z" }] });
    expect(await res.json()).toEqual({ ok: true, inserted: 1 });
  });

  it("refuses an oversized batch", async () => {
    const rows = Array.from({ length: 5001 }, () => ({
      session_id: "5e550000-0000-4000-8000-000000000001",
      protocol: "srt",
      recorded_at: "2026-11-02T10:00:00.000Z",
    }));
    expect((await post("/session-stats", { rows })).status).toBe(400);
  });
});

describe("POST /me/ws-token", () => {
  it("returns a token for this node, scope ingest-node, and the ws base url", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).WS_SERVER_URL = "https://ws.example.com/ws/";
    const res = await post("/me/ws-token", {});
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { token: string; ws_server_url: string };
    expect(body.ws_server_url).toBe("wss://ws.example.com");
    const verify = service.createServiceTokenVerifier({ keys: [publicKey as never] });
    expect(await verify(body.token, "ingest-node")).toEqual({ service: "rest-api", claims: { node: NODE_A } });
  });

  it("prefers the node-facing ws-server address when one is set", async () => {
    const { env } = await import("@/env");
    Object.assign(env as Record<string, unknown>, { WS_SERVER_URL: "ws://localhost:8000", WS_SERVER_NODE_URL: "ws://host.docker.internal:8000" });
    try {
      const body = (await (await post("/me/ws-token", {})).json()) as { ws_server_url: string };
      expect(body.ws_server_url).toBe("ws://host.docker.internal:8000");
    } finally {
      (env as Record<string, unknown>).WS_SERVER_NODE_URL = undefined;
    }
  });

  it("404 for a node that was deleted, even while its key is still cached", async () => {
    deletedNodes.add(NODE_A);
    expect((await post("/me/ws-token", {})).status).toBe(404);
  });

  it("404 when this environment has no ws-server", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).WS_SERVER_URL = undefined;
    expect((await post("/me/ws-token", {})).status).toBe(404);
  });

  it("404 when rest-api has no service signing key", async () => {
    const saved = process.env.WS_SERVICE_SIGNING_JWK;
    delete process.env.WS_SERVICE_SIGNING_JWK;
    try {
      expect((await post("/me/ws-token", {})).status).toBe(404);
    } finally {
      process.env.WS_SERVICE_SIGNING_JWK = saved;
    }
  });
});
