import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import type { OpenedSession } from "./sessions";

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
  stream_key_prefix: string;
  live_session_id?: string;
  started_at: string;
  ended_at: string | null;
  last_bitrate_kbps: number | null;
};
let sessions: Map<string, SessionRow>;
/** The phone's live session, by its wire id. */
const WIRE_ID = "9f3c2a71e04b5d18";
const LIVE_ID = "11110000-0000-4000-8000-000000000001";
let liveSessions: Map<string, Record<string, unknown>>;
let liveReadFails: boolean;
/** Holds the next read of a live session, or the next insert, back until the promise resolves. */
let holdRead: Promise<void> | null;
let holdInsert: Promise<void> | null;
/** Calls that got as far as the reads and inserts above. */
let reached: { reads: number; inserts: number };
/** Rows the database refused: a live session has one open row per node. */
let conflicts: number;
/** The SRT passphrase of "good-key". */
let passphrase: string | null;
let statsInserted: Record<string, unknown>[];
let registered: unknown[];
let unregistered: string[];
let broadcasts: { userId: string; type: string; payload: unknown }[];
let registerFails: boolean;
let nextId: number;
let deletedNodes: Set<string>;
let readyNodes: string[];
let touched: string[];
let markReadyFails: boolean;

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({
  env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: "ws://ws.test" },
}));
// Spread the real exports: bun shares module mocks across test files.
const realNodeQueries = await import("@repo/supabase/queries/ingest/nodes");
mock.module("@repo/supabase/queries/ingest/nodes", () => ({
  ...realNodeQueries,
  lookupIngestNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
  getIngestNodeById: async (_c: unknown, id: string) => (deletedNodes.has(id) ? null : { id, status: "linked" }),
  markIngestNodeReady: async (_c: unknown, id: string) => {
    if (markReadyFails) throw new Error("connection refused");
    readyNodes.push(id);
  },
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  getStreamKeyOwner: async (_c: unknown, key: string) => {
    if (key === "db-down") throw new Error("connection refused");
    if (key !== "good-key") return null;
    return { user_id: USER, key_id: KEY_ID, label: "Camera 1", key_prefix: "good-key", srt_passphrase: passphrase };
  },
  touchStreamKey: async (_c: unknown, keyId: string) => {
    touched.push(keyId);
  },
  getOutputKeysForKey: async () => ({ data: [{ output_key: "out-1" }, { output_key: "out-2" }], error: null }),
  insertIngestSession: async (_c: unknown, row: Omit<SessionRow, "id" | "ended_at" | "last_bitrate_kbps">) => {
    const hold = holdInsert;
    holdInsert = null;
    reached.inserts++;
    if (hold) await hold;
    const isOpen = (s: SessionRow) => s.live_session_id === row.live_session_id && s.node_id === row.node_id && !s.ended_at;
    if (row.live_session_id && [...sessions.values()].some(isOpen)) {
      conflicts++;
      return { data: null, error: { code: "23505" } };
    }
    const id = `5e550000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
    sessions.set(id, { ...row, id, ended_at: null, last_bitrate_kbps: null });
    return { data: { id }, error: null };
  },
  endIngestSession: async (_c: unknown, id: string, nodeId: string, bitrate: number | null) => {
    const row = sessions.get(id);
    if (!row || row.node_id !== nodeId) return null;
    if (row.last_bitrate_kbps !== null) return { user_id: row.user_id, firstReport: false };
    Object.assign(row, { ended_at: row.ended_at ?? "now", last_bitrate_kbps: bitrate });
    return { user_id: row.user_id, firstReport: true };
  },
  getIngestSessionOwnersForNode: async (_c: unknown, ids: string[], nodeId: string) =>
    new Map(ids.flatMap((id) => (sessions.get(id)?.node_id === nodeId ? [[id, sessions.get(id)!.user_id]] : []))),
  insertIngestSessionStatsBatch: async (_c: unknown, rows: Record<string, unknown>[]) => {
    statsInserted.push(...rows);
    return { error: null };
  },
}));
const realNodeSessions = await import("@repo/supabase/queries/ingest/node-sessions");
mock.module("@repo/supabase/queries/ingest/node-sessions", () => ({
  ...realNodeSessions,
  endOpenIngestSessionsForLiveSession: async (_c: unknown, liveSessionId: string, nodeId: string, startedBefore: Date) => {
    const open = [...sessions.values()].filter(
      (s) => s.live_session_id === liveSessionId && s.node_id === nodeId && !s.ended_at && Date.parse(s.started_at) < startedBefore.getTime(),
    );
    for (const session of open) session.ended_at = "now";
    return open.map(({ id, user_id }) => ({ id, user_id }));
  },
}));
const realLiveSessions = await import("@repo/supabase/queries/ingest/live-sessions");
mock.module("@repo/supabase/queries/ingest/live-sessions", () => ({
  ...realLiveSessions,
  getLiveSessionByWireId: async (_c: unknown, wireId: string) => {
    const hold = holdRead;
    holdRead = null;
    reached.reads++;
    if (hold) await hold;
    if (liveReadFails) throw new Error("connection reset");
    return liveSessions.get(wireId) ?? null;
  },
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

const access = await import("@/modules/live-sessions/access");
const sentry = await import("@repo/sentry");
/** For a stream key. */
const mayOpen = spyOn(access, "accountMayOpenSession");
/** For a phone, whose live session is open already. */
const mayKeep = spyOn(access, "accountMayKeepSessions");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  mayOpen.mockRestore();
  mayKeep.mockRestore();
  report.mockRestore();
});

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
  liveSessions = new Map([
    [
      WIRE_ID,
      {
        id: LIVE_ID,
        wire_id: WIRE_ID,
        user_id: USER,
        key_id: KEY_ID,
        key_label: "Phone",
        key_prefix: "swk_live",
        key_is_active: true,
        node_id: NODE_A,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        ended_at: null,
        revoked_at: null,
      },
    ],
  ]);
  liveReadFails = false;
  holdRead = holdInsert = null;
  reached = { reads: 0, inserts: 0 };
  conflicts = 0;
  passphrase = null;
  touched = [];
  for (const access of [mayOpen, mayKeep]) access.mockReset().mockImplementation(async (userId) => userId === USER);
  report.mockReset().mockReturnValue(undefined);
  statsInserted = [];
  registered = [];
  unregistered = [];
  broadcasts = [];
  registerFails = false;
  nextId = 0;
  deletedNodes = new Set();
  readyNodes = [];
  markReadyFails = false;
  resetKeyFailures();
  service.resetSigningKey();
  const { env } = await import("@/env");
  (env as Record<string, unknown>).WS_SERVER_URL = "ws://ws.test";
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const post = (path: string, body: unknown, key: string | null = NODE_A_KEY, signal?: AbortSignal) =>
  app.request(`/api/ingest-nodes${path}`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  });
const open = (key = NODE_A_KEY) => post("/sessions", { protocol: "srt", stream_key: "good-key", remote_ip: "10.0.0.1" }, key);
const openLive = (wireId = WIRE_ID, key = NODE_A_KEY) =>
  post("/sessions", { protocol: "swl", live_session_id: wireId, remote_ip: "10.0.0.2" }, key);
const idOf = async (res: Response | Promise<Response>) => ((await (await res).json()) as { session_id: string }).session_id;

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
    // The key's prefix stays on the session, so a rotation shows at the next check.
    expect(sessions.get(body.session_id)).toMatchObject({ node_id: NODE_A, stream_key_prefix: "good-key" });
    expect(registered).toEqual([{ session_id: body.session_id, user_id: USER, node_id: NODE_A, stream_key_id: KEY_ID, label: "Camera 1" }]);
  });

  it("an unknown key gets 403 and opens nothing", async () => {
    const res = await post("/sessions", { protocol: "srt", stream_key: "nope" });
    expect(res.status).toBe(403);
    expect(sessions.size).toBe(0);
  });

  it("a key of an account without access gets the same 403, also while the key is still on", async () => {
    mayOpen.mockResolvedValue(false);
    expect((await open()).status).toBe(403);
    expect(sessions.size).toBe(0);
    expect(mayOpen.mock.calls).toEqual([[USER]]);
  });

  it("an account that can't be read is a 500 and not counted as a wrong key", async () => {
    mayOpen.mockRejectedValue(new Error("open: ban read refused"));
    for (let i = 0; i < 31; i++) expect((await open()).status).toBe(500);
    mayOpen.mockResolvedValue(false);
    expect((await open()).status).toBe(403);
  });

  it("keeps when the node asked as the start of the session", async () => {
    const asked = new Date("2026-12-01T10:00:00.000Z");
    setSystemTime(asked);
    try {
      expect(sessions.get(await idOf(open()))!.started_at).toBe(asked.toISOString());
    } finally {
      setSystemTime();
    }
  });

  it("carries the key's SRT passphrase", async () => {
    passphrase = "Secret-pass-123";
    expect(await (await open()).json()).toMatchObject({ srt_passphrase: "Secret-pass-123" });
  });

  it.each(["rtmp", "srt", "srtla"])("opens a session over %s", async (protocol) => {
    const res = await post("/sessions", { protocol, stream_key: "good-key" });
    expect(res.status).toBe(201);
    const { session_id } = (await res.json()) as { session_id: string };
    expect(sessions.get(session_id)).toMatchObject({ protocol });
  });

  it("a failed ws-server registration doesn't fail the open", async () => {
    registerFails = true;
    expect((await open()).status).toBe(201);
  });

  it("over the limit a wrong key gets 429 on that node only, a valid key still opens", async () => {
    const guess = (key: string, node = NODE_A_KEY) => post("/sessions", { protocol: "srt", stream_key: key }, node);
    for (let i = 0; i < 30; i++) expect((await guess(`guess-${i}`)).status).toBe(403);
    const refused = await guess("guess-30");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many invalid stream keys", code: "key_miss_limit" });
    expect((await guess("guess-30", NODE_B_KEY)).status).toBe(403);
    expect((await open()).status).toBe(201);
  });

  describe("the 10 minutes of the limit", () => {
    const START = Date.parse("2026-12-02T00:00:00Z");
    const MINUTE = 60_000;
    const at = (ms: number) => setSystemTime(new Date(START + ms));
    const lapsed = async () => (await post("/sessions", { protocol: "srt", stream_key: "lapsed-plan-key" })).status;
    afterEach(() => {
      setSystemTime();
    });

    it("start at the first wrong key; refused ones don't make them longer", async () => {
      at(0);
      for (let i = 0; i < 30; i++) expect(await lapsed()).toBe(403);
      for (const ms of [0, 5 * MINUTE, 10 * MINUTE - 1]) {
        at(ms);
        expect(await lapsed()).toBe(429);
      }
      at(10 * MINUTE);
      expect(await lapsed()).toBe(403);
    });

    it("an encoder that keeps trying a refused key is in nobody else's way", async () => {
      const statuses: number[] = [];
      for (let t = 0; t < 10 * MINUTE; t += 5000) {
        at(t);
        statuses.push(await lapsed());
        expect((await open()).status).toBe(201);
      }
      expect(statuses.filter((s) => s === 403)).toHaveLength(30);
      expect(statuses.filter((s) => s === 429)).toHaveLength(90);
    });

    it("is reported once an hour per node, with the node only", async () => {
      // Later than the tests above: they reported this node too.
      const inHour = async (hour: number) => {
        at(hour * 60 * MINUTE);
        report.mockClear();
        for (let i = 0; i < 40; i++) await lapsed();
        at(hour * 60 * MINUTE + 11 * MINUTE);
        for (let i = 0; i < 40; i++) await lapsed();
        return report.mock.calls as unknown[];
      };
      const once = [[expect.objectContaining({ message: "ingest node over its stream key miss limit" }), "ingest-nodes.stream-key-misses", { nodeId: NODE_A }]];
      expect(await inHour(20_000)).toEqual(once);
      expect(await inHour(20_002)).toEqual(once);
    });
  });

  it("a failed lookup is a 500 and not counted as a wrong key", async () => {
    for (let i = 0; i < 31; i++) {
      expect((await post("/sessions", { protocol: "srt", stream_key: "db-down" })).status).toBe(500);
    }
    expect((await post("/sessions", { protocol: "srt", stream_key: "nope" })).status).toBe(403);
  });

  it("parallel guesses can't slip past the limit", async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => post("/sessions", { protocol: "srt", stream_key: `guess-${i}` })),
    );
    expect(results.filter((r) => r.status === 403)).toHaveLength(30);
    expect(results.filter((r) => r.status === 429)).toHaveLength(10);
  });

  it("valid keys don't use up the limit", async () => {
    for (let i = 0; i < 40; i++) expect((await open()).status).toBe(201);
  });

  it("needs a node API key and a valid body", async () => {
    expect((await post("/sessions", { protocol: "srt", stream_key: "good-key" }, null)).status).toBe(401);
    expect((await post("/sessions", { protocol: "webrtc", stream_key: "good-key" })).status).toBe(400);
  });
});

describe("POST /sessions for a phone's live session", () => {
  const START = Date.now();
  const at = (ms: number) => setSystemTime(new Date(START + ms));
  afterEach(() => {
    setSystemTime();
  });
  const until = async (reachedIt: () => boolean) => {
    while (!reachedIt()) await settle();
  };

  it("opens it for the live session's owner and key, without the key's SRT passphrase", async () => {
    passphrase = "Secret-pass-123";
    const res = await openLive();
    expect(res.status).toBe(201);
    const body = (await res.json()) as OpenedSession;
    expect(body).toEqual({
      session_id: expect.any(String),
      user_id: USER,
      stream_key_id: KEY_ID,
      label: "Phone",
      output_keys: ["out-1", "out-2"],
      srt_passphrase: null,
    });
    expect(sessions.get(body.session_id)).toMatchObject({
      protocol: "swl",
      live_session_id: LIVE_ID,
      node_id: NODE_A,
      stream_key_prefix: "swk_live",
      remote_ip: "10.0.0.2",
    });
    expect(registered).toEqual([{ session_id: body.session_id, user_id: USER, node_id: NODE_A, stream_key_id: KEY_ID, label: "Phone" }]);
    expect(touched).toEqual([KEY_ID]);
  });

  it("a stream key's row says nothing about a live session: an older database takes it", async () => {
    expect(sessions.get(await idOf(open()))).not.toHaveProperty("live_session_id");
  });

  it("asked again, ends the row this node left open and tells ws-server and the owner", async () => {
    at(0);
    const first = await idOf(openLive());
    at(6000);
    const second = await idOf(openLive());
    await settle();
    expect(sessions.get(first)!.ended_at).not.toBeNull();
    expect(sessions.get(second)!.ended_at).toBeNull();
    expect(unregistered).toEqual([first]);
    expect(broadcasts).toEqual([
      { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id: first, node_id: NODE_A } },
    ]);
  });

  it("leaves another node's open row alone", async () => {
    liveSessions.get(WIRE_ID)!.node_id = null;
    const theirs = await idOf(openLive(WIRE_ID, NODE_B_KEY));
    const mine = await idOf(openLive());
    await settle();
    expect(sessions.get(theirs)!.ended_at).toBeNull();
    expect(sessions.get(mine)).toMatchObject({ node_id: NODE_A, ended_at: null });
    expect(unregistered).toEqual([]);
  });

  it("two calls at the same moment: one opens, the other is told to ask again and reports nothing", async () => {
    at(0);
    const answers = await Promise.all([openLive(), openLive()]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 500]);
    expect(conflicts).toBe(2);
    const opened = answers.find((res) => res.status === 201)!;
    expect([...sessions.values()]).toEqual([expect.objectContaining({ id: await idOf(opened), ended_at: null })]);
    expect(report).not.toHaveBeenCalled();
  });

  it("a call that took too long leaves the row of the later call alone", async () => {
    const read = Promise.withResolvers<void>();
    at(0);
    holdRead = read.promise;
    const slow = openLive();
    await until(() => reached.reads === 1);
    // The node gives up after 5 s and asks again.
    at(6000);
    const inUse = await idOf(openLive());
    at(8000);
    read.resolve();
    expect((await slow).status).toBe(500);
    await settle();
    expect([...sessions.values()]).toEqual([expect.objectContaining({ id: inUse, ended_at: null })]);
    expect([unregistered, broadcasts]).toEqual([[], []]);
    expect(report).not.toHaveBeenCalled();
  });

  it("the later call gets the open row, also when the earlier one's insert came just before its own", async () => {
    const [read, insert] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    at(0);
    holdRead = read.promise;
    const slow = openLive();
    await until(() => reached.reads === 1);
    at(6000);
    holdInsert = insert.promise;
    const again = openLive();
    await until(() => reached.inserts === 1);
    read.resolve();
    const late = await idOf(slow);
    insert.resolve();
    const inUse = await idOf(again);
    await settle();
    expect(sessions.get(inUse)!.ended_at).toBeNull();
    expect(sessions.get(late)!.ended_at).not.toBeNull();
    expect(unregistered).toEqual([late]);
  });

  it("a call that the node gave up on opens nothing and ends nothing", async () => {
    at(0);
    const inUse = await idOf(openLive());
    touched = [];
    const read = Promise.withResolvers<void>();
    const node = new AbortController();
    at(6000);
    holdRead = read.promise;
    const left = post("/sessions", { protocol: "swl", live_session_id: WIRE_ID }, NODE_A_KEY, node.signal);
    await until(() => reached.reads === 2);
    node.abort();
    read.resolve();
    expect((await left).status).toBe(500);
    expect([...sessions.values()]).toEqual([expect.objectContaining({ id: inUse, ended_at: null })]);
    expect(touched).toEqual([]);
  });

  it("refuses one that is unknown, over, or bound to another node, and opens nothing", async () => {
    expect((await openLive("00000000000000ff")).status).toBe(403);
    const row = liveSessions.get(WIRE_ID)!;
    for (const change of [
      { ended_at: "2026-12-01T00:00:00Z" },
      { revoked_at: "2026-12-01T00:00:00Z" },
      { expires_at: new Date(Date.now() - 1000).toISOString() },
      { key_is_active: false },
      { user_id: "0e0e0000-0000-4000-8000-0000000000ff" }, // an account without access
      { node_id: NODE_B },
    ]) {
      liveSessions.set(WIRE_ID, { ...row, ...change });
      expect((await openLive()).status).toBe(403);
    }
    expect(sessions.size).toBe(0);
    expect(touched).toEqual([]);
  });

  it("wrong ones count like wrong keys; a good one still opens", async () => {
    for (let i = 0; i < 30; i++) expect((await openLive("00000000000000ff")).status).toBe(403);
    expect((await openLive("00000000000000ff")).status).toBe(429);
    expect((await post("/sessions", { protocol: "srt", stream_key: "nope" })).status).toBe(429);
    expect((await openLive()).status).toBe(201);
    expect((await openLive("00000000000000ff", NODE_B_KEY)).status).toBe(403);
  });

  it("goes on for an account that may keep its sessions but not start a new stream", async () => {
    mayOpen.mockResolvedValue(false);
    expect((await openLive()).status).toBe(201);
    expect((await open()).status).toBe(403);
    mayKeep.mockResolvedValue(false);
    expect((await openLive()).status).toBe(403);
  });

  it("a failed read is a 500 and not counted", async () => {
    liveReadFails = true;
    for (let i = 0; i < 31; i++) expect((await openLive()).status).toBe(500);
    liveReadFails = false;
    mayKeep.mockRejectedValue(new Error("plan lookup refused"));
    expect((await openLive()).status).toBe(500);
    expect((await openLive("00000000000000ff")).status).toBe(403);
    expect(sessions.size).toBe(0);
  });

  it("takes stats and ends like any other session", async () => {
    const id = await idOf(openLive());
    const res = await post("/session-stats", { rows: [{ session_id: id, protocol: "swl", recorded_at: statsTime(0), kbps: 630 }] });
    expect(await res.json()).toEqual({ ok: true, inserted: 1 });
    expect((await post(`/sessions/${id}/end`, { last_bitrate_kbps: 630, reason: "stopped" })).status).toBe(200);
    expect(sessions.get(id)!.last_bitrate_kbps).toBe(630);
  });
});

describe("POST /srt-passphrase", () => {
  const lookup = (streamKey: string, key: string | null = NODE_A_KEY) => post("/srt-passphrase", { stream_key: streamKey }, key);

  it("answers a key's passphrase, or null for a key without one, and does nothing else", async () => {
    const none = await lookup("good-key");
    expect(none.status).toBe(200);
    expect(none.headers.get("cache-control")).toBe("no-store");
    expect(await none.json()).toEqual({ srt_passphrase: null });

    passphrase = "Secret-pass-123";
    expect(await (await lookup("good-key")).json()).toEqual({ srt_passphrase: "Secret-pass-123" });
    expect(sessions.size).toBe(0);
    expect(touched).toEqual([]);
  });

  it("a key that can't be read, or whose passphrase can't, is a 500 without the field, and not a wrong key", async () => {
    for (let i = 0; i < 31; i++) {
      const res = await lookup("db-down");
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Could not look up the stream key" });
    }
    expect((await lookup("nope")).status).toBe(403);
    // Asked again and again, reported once, and never with the key.
    expect(report.mock.calls).toEqual([[expect.any(Error), "ingest-nodes.srt-passphrase", { nodeId: NODE_A }]]);
  });

  it("a key of an account without access is refused as at the open; one that can't be read is a 500", async () => {
    passphrase = "Secret-pass-123";
    mayOpen.mockResolvedValue(false);
    expect((await lookup("good-key")).status).toBe(403);
    mayOpen.mockRejectedValue(new Error("passphrase: ban read refused"));
    expect((await lookup("good-key")).status).toBe(500);
  });

  it("wrong keys count together with the ones at the open; a good key is always answered", async () => {
    for (let i = 0; i < 15; i++) expect((await lookup(`guess-${i}`)).status).toBe(403);
    for (let i = 0; i < 15; i++) expect((await post("/sessions", { protocol: "srt", stream_key: `guess-${i}` })).status).toBe(403);
    const refused = await lookup("guess-30");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many invalid stream keys", code: "key_miss_limit" });
    expect((await post("/sessions", { protocol: "srt", stream_key: "guess-30" })).status).toBe(429);
    expect((await lookup("good-key")).status).toBe(200);
    expect((await lookup("guess-30", NODE_B_KEY)).status).toBe(403);
  });

  it("isn't limited for load: the node would take that for a refused key", async () => {
    const answers = await Promise.all(Array.from({ length: 200 }, () => lookup("good-key")));
    expect(answers.every((res) => res.status === 200)).toBe(true);
  });

  it("needs a node API key and a stream key", async () => {
    expect((await lookup("good-key", null)).status).toBe(401);
    expect((await post("/srt-passphrase", {})).status).toBe(400);
    expect((await lookup("")).status).toBe(400);
    expect((await lookup("x".repeat(257))).status).toBe(400);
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

  it("passes the node's reason on, and leaves out one it doesn't know", async () => {
    const sentFor = async (reason: string) => {
      broadcasts = [];
      const id = await idOf(open());
      expect((await post(`/sessions/${id}/end`, { last_bitrate_kbps: 100, reason })).status).toBe(200);
      await settle();
      return broadcasts.map((b) => b.payload as { session_id: string; reason?: string }).filter((p) => p.session_id === id);
    };
    for (const reason of ["stopped", "idle", "expired", "replaced"]) {
      expect(await sentFor(reason)).toEqual([{ session_id: expect.any(String), node_id: NODE_A, reason }] as never);
    }
    const [unknown] = await sentFor("exploded");
    expect(unknown).not.toHaveProperty("reason");
  });

  it("is idempotent: a second end changes nothing and doesn't broadcast again", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 100 });
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 999 })).status).toBe(200);
    await settle();
    expect(sessions.get(session_id)!.last_bitrate_kbps).toBe(100);
    expect(broadcasts).toHaveLength(1);
  });

  it("stores the bitrate and broadcasts once for a session that a key change had ended", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    sessions.get(session_id)!.ended_at = "earlier";
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 4500 });
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: 999 });
    await settle();
    expect(sessions.get(session_id)).toMatchObject({ ended_at: "earlier", last_bitrate_kbps: 4500 });
    expect(broadcasts).toEqual([
      { userId: USER, type: "streamwizard.ingest_session_ended", payload: { session_id, node_id: NODE_A } },
    ]);
  });

  it("another node's session gets the same 404 as a missing one", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    expect((await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: null }, NODE_B_KEY)).status).toBe(404);
    expect((await post("/sessions/5e550000-0000-4000-8000-0000000000ff/end", { last_bitrate_kbps: null })).status).toBe(404);
    expect((await post("/sessions/not-a-uuid/end", { last_bitrate_kbps: null })).status).toBe(404);
    expect(sessions.get(session_id)!.ended_at).toBeNull();
  });
});

/** A time in the stats tests, in seconds after the first sample. */
const statsTime = (second: number) => new Date(Date.UTC(2026, 10, 2, 10, 0, 0) + second * 1000).toISOString();

describe("POST /session-stats", () => {
  it("keeps rows for the node's own sessions, fills user_id, drops the rest", async () => {
    const { session_id: mine } = (await (await open()).json()) as { session_id: string };
    const { session_id: theirs } = (await (await open(NODE_B_KEY)).json()) as { session_id: string };
    const row = (session_id: string, second = 0) => ({ session_id, protocol: "srt", recorded_at: statsTime(second), kbps: 4000 });
    const res = await post("/session-stats", {
      rows: [row(mine), row(theirs), row("5e550000-0000-4000-8000-0000000000ff"), row(mine, 10)],
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, inserted: 2 });
    expect(statsInserted.map((r) => [r.session_id, r.user_id])).toEqual([
      [mine, USER],
      [mine, USER],
    ]);
  });

  it("keeps the rows of a session over swl", async () => {
    const session_id = await idOf(openLive());
    const res = await post("/session-stats", { rows: [{ session_id, protocol: "swl", recorded_at: statsTime(0), kbps: 3000 }] });
    expect(res.status).toBe(202);
    expect(statsInserted.map((r) => [r.session_id, r.protocol, r.kbps])).toEqual([[session_id, "swl", 3000]]);
  });

  it("stores a 30 s batch of 1 s samples as one row per 10 s", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    // Newest first: the order in the batch must not matter.
    const rows = Array.from({ length: 30 }, (_, i) => 29 - i).map((second) => ({
      session_id,
      protocol: "srt",
      recorded_at: statsTime(second),
      kbps: second < 10 ? 1000 + second : 3000,
      mbps_recv_rate: second < 10 ? 1 : 3,
      mbps_bandwidth: null,
      rtt_ms: second === 4 ? 250 : 40,
      pkt_recv_loss: 1,
      pkt_recv_loss_total: second + 1,
      byte_recv_total: (second + 1) * 100,
    }));
    const res = await post("/session-stats", { rows });
    expect(await res.json()).toEqual({ ok: true, inserted: 3 });
    expect(statsInserted.map((r) => r.recorded_at)).toEqual([statsTime(9), statsTime(19), statsTime(29)]);
    expect(statsInserted[0]).toEqual({
      session_id,
      user_id: USER,
      protocol: "srt",
      recorded_at: statsTime(9),
      kbps: 1005, // 1004.5: the column is an integer
      mbps_recv_rate: 1,
      mbps_bandwidth: null,
      rtt_ms: 250,
      pkt_recv_loss: 10,
      pkt_recv_drop: null,
      pkt_recv_retrans: null,
      pkt_recv_loss_total: 10,
      byte_recv_total: 1000,
    });
    expect(statsInserted[2]).toMatchObject({ kbps: 3000, rtt_ms: 40, pkt_recv_loss_total: 30, byte_recv_total: 3000 });
  });

  it("gives 3 rows for a batch off the 10 s grid, and leaves missing fields out of the sums", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    const rows = Array.from({ length: 30 }, (_, i) => ({
      session_id,
      protocol: "srt",
      recorded_at: statsTime(5 + i),
      ...(i % 2 === 0 ? { kbps: 2000, pkt_recv_drop: 2, byte_recv_total: i * 10 } : { pkt_recv_drop: null }),
    }));
    expect(await (await post("/session-stats", { rows })).json()).toEqual({ ok: true, inserted: 3 });
    expect(statsInserted.map((r) => r.recorded_at)).toEqual([statsTime(14), statsTime(24), statsTime(34)]);
    // Samples 0 to 9: five of them carry a drop count, the last byte total is sample 8's.
    expect(statsInserted[0]).toMatchObject({ kbps: 2000, pkt_recv_drop: 10, byte_recv_total: 80, pkt_recv_loss: null });
  });

  it("never mixes two sessions, and keeps RTMP rows that only carry throughput", async () => {
    const { session_id: first } = (await (await open()).json()) as { session_id: string };
    const { session_id: second } = (await (await open()).json()) as { session_id: string };
    const rows = [0, 1, 2].flatMap((s) => [
      { session_id: first, protocol: "rtmp", recorded_at: statsTime(s), kbps: 1000 },
      { session_id: second, protocol: "srt", recorded_at: statsTime(s), kbps: 5000 },
    ]);
    expect(await (await post("/session-stats", { rows })).json()).toEqual({ ok: true, inserted: 2 });
    expect(statsInserted.map((r) => [r.session_id, r.protocol, r.kbps, r.rtt_ms])).toEqual([
      [first, "rtmp", 1000, null],
      [second, "srt", 5000, null],
    ]);
  });

  it("accepts rows for a session that already ended", async () => {
    const { session_id } = (await (await open()).json()) as { session_id: string };
    await post(`/sessions/${session_id}/end`, { last_bitrate_kbps: null });
    const res = await post("/session-stats", { rows: [{ session_id, protocol: "srt", recorded_at: statsTime(0) }] });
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
    const verify = service.createServiceTokenVerifier({ keys: [publicKey as never] }, "ws-server");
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
    expect(readyNodes).toEqual([NODE_A]);
  });

  it("makes the calling node ready: its ingest runs", async () => {
    await open(NODE_B_KEY);
    expect(readyNodes).toEqual([]);
    await post("/me/ws-token", {}, NODE_B_KEY);
    expect(readyNodes).toEqual([NODE_B]);
  });

  it("still returns a token when the node can't be marked ready", async () => {
    markReadyFails = true;
    expect((await post("/me/ws-token", {})).status).toBe(200);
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
