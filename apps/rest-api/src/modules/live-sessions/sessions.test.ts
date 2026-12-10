import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";

// POST /api/live/sessions, /renew and /end, against in-memory stand-ins for the
// live_sessions table, the stream keys and the plans. The real crypto runs,
// so the stored row and the ingest lookup are checked end to end.

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const ENDPOINTS = [{ host: "192.168.1.20", port: 7000 }];
const NODE_KEY = `live-test-node-${randomBytes(8).toString("hex")}`;
const NODE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

/** Bearer `user-<n>` signs in as a user with this id. */
const userId = (n: number) => `0e0e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER_A = userId(1);
const USER_B = userId(2);

type Key = { id: string; user_id: string; stream_key: string; is_active: boolean };
type Session = {
  wire_id: string;
  user_id: string;
  key_id: string;
  stream_key_at_create: string;
  secret_ciphertext: string;
  secret_iv: string;
  secret_tag: string;
  protocol_version: number;
  created_ip: string | null;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
  revoked_at: string | null;
  latency_ms: number | null;
  latency_max_ms: number | null;
  node_id: string | null;
};
let keys: Map<string, Key>;
let sessions: Map<string, Session>;
let planHolders: Set<string>;
let ownerLookups: number;
let keyListError: string | null;
let createError: string | null;
let takenWireIds: number;
let renewError: string | null;
let renewCalls: number;
/** The lifetime the last create_live_session call got. */
let createLifetimes: number[];
/** Runs right after a successful key lookup, e.g. to rotate the key before the insert. */
let afterOwnerLookup: (() => void) | null;

/** ingest_nodes rows with their region, as listLiveIngestNodes reads them. Empty: the LIVE_INGEST_ENDPOINTS fallback. */
let nodeRows: LiveIngestNodeRow[];
let nodeListError: string | null;
let nodeListCalls: number;
/** The account's open plugin sessions' nodes, newest first (listOpenPluginSessionNodeIds). */
let pluginNodeIds: Map<string, string[]>;
let pluginNodeReadFails: boolean;
let pluginNodeReads: number;

const KEY_A1 = "4e440000-0000-4000-8000-0000000000a1";
const KEY_A2 = "4e440000-0000-4000-8000-0000000000a2";
const KEY_B1 = "4e440000-0000-4000-8000-0000000000b1";
const KEY_OFF = "4e440000-0000-4000-8000-0000000000a9";
/** A key id nobody has. */
const guessId = (i: number) => `9e990000-0000-4000-8000-${String(i).padStart(12, "0")}`;

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({
  env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: undefined, LIVE_INGEST_ENDPOINTS: ENDPOINTS, LIVE_LATENCY_MS: 2000, LIVE_MAX_LATENCY_MS: 5000, LIVE_SESSION_LIFETIME_S: 86400 },
}));
// Spread the real exports: bun shares module mocks across test files.
const realNodeQueries = await import("@repo/supabase/queries/ingest/nodes");
mock.module("@repo/supabase/queries/ingest/nodes", () => ({
  ...realNodeQueries,
  lookupIngestNodeByApiKeyHash: async (_c: unknown, keyHash: string) => (keyHash === hash(NODE_KEY) ? NODE_ID : null),
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  // The user's active keys in insertion order (the real one orders by created_at).
  listActiveIngestKeysForUser: async (_c: unknown, user: string, keyId?: string) => {
    ownerLookups++;
    if (keyListError) return { data: null, error: { code: keyListError } };
    const data = [...keys.values()]
      .filter((k) => k.user_id === user && k.is_active && (keyId === undefined || k.id === keyId))
      .map(({ id, stream_key }) => ({ id, label: `Key ${id.slice(-2)}`, stream_key }));
    if (data.length > 0) afterOwnerLookup?.();
    return { data, error: null };
  },
  getOutputKeysForKey: async () => ({ data: [{ output_key: "out-1" }], error: null }),
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  getUserActiveSubscriptionId: async (_c: unknown, user: string) => (planHolders.has(user) ? `sub-${user}` : null),
  userHasActiveSubscription: async (_c: unknown, user: string) => planHolders.has(user),
}));
const realRegions = await import("@repo/supabase/queries/ingest/regions");
mock.module("@repo/supabase/queries/ingest/regions", () => ({
  ...realRegions,
  // The real filter and order over the in-memory rows.
  listLiveIngestNodes: async () => {
    nodeListCalls++;
    if (nodeListError) return { data: null, error: nodeListError };
    return { data: realRegions.liveNodesFromRows(nodeRows), error: null };
  },
}));
const realPlugin = await import("@repo/supabase/queries/obs-plugin/plugin-sessions");
mock.module("@repo/supabase/queries/obs-plugin/plugin-sessions", () => ({
  ...realPlugin,
  listOpenPluginSessionNodeIds: async (_c: unknown, user: string) => {
    pluginNodeReads++;
    if (pluginNodeReadFails) throw { code: "08006" };
    return pluginNodeIds.get(user) ?? [];
  },
}));
const realLive = await import("@repo/supabase/queries/ingest/live-sessions");
mock.module("@repo/supabase/queries/ingest/live-sessions", () => ({
  ...realLive,
  // What create_live_session does: refuse a changed key, revoke the key's
  // open sessions, insert.
  createLiveSession: async (
    _c: unknown,
    row: Omit<Session, "created_at" | "expires_at" | "ended_at" | "revoked_at" | "stream_key_at_create"> & { stream_key: string; lifetime_s: number; latency_ms: number },
  ) => {
    createLifetimes.push(row.lifetime_s);
    if (createError) return { data: null, error: { code: createError } };
    if (takenWireIds > 0) {
      takenWireIds--;
      return { data: null, error: { code: "23505" } };
    }
    const key = keys.get(row.key_id);
    if (!key || key.user_id !== row.user_id || key.stream_key !== row.stream_key || !key.is_active) {
      return { data: null, error: null };
    }
    for (const s of sessions.values()) {
      if (s.key_id === row.key_id && !s.revoked_at && !s.ended_at) s.revoked_at = new Date().toISOString();
    }
    const { stream_key, lifetime_s, ...rest } = row;
    const created_at = new Date().toISOString().replace("Z", "+00:00");
    const expires_at = new Date(Date.now() + lifetime_s * 1000).toISOString().replace("Z", "+00:00");
    sessions.set(row.wire_id, { ...rest, stream_key_at_create: stream_key, created_at, expires_at, ended_at: null, revoked_at: null });
    return { data: { wire_id: row.wire_id, expires_at, latency_ms: row.latency_ms, latency_max_ms: row.latency_max_ms }, error: null };
  },
  // What renew_live_session does: the user's own open, unexpired session
  // with an active key gets now + lifetime.
  renewLiveSessionForUser: async (_c: unknown, wireId: string, user: string, lifetimeS: number) => {
    renewCalls++;
    if (renewError) return { data: null, error: { code: renewError } };
    const s = sessions.get(wireId);
    const key = s && keys.get(s.key_id);
    if (!s || !key || s.user_id !== user || key.user_id !== user || s.ended_at || s.revoked_at || !key.is_active || Date.parse(s.expires_at) <= Date.now()) {
      return { data: null, error: null };
    }
    s.expires_at = new Date(Date.now() + lifetimeS * 1000).toISOString().replace("Z", "+00:00");
    return { data: { wire_id: s.wire_id, expires_at: s.expires_at }, error: null };
  },
  endLiveSessionForUser: async (_c: unknown, wireId: string, user: string) => {
    const s = sessions.get(wireId);
    if (!s || s.user_id !== user) return null;
    if (s.ended_at) return { endedNow: false };
    s.ended_at = new Date().toISOString();
    return { endedNow: true };
  },
  getLiveSessionByWireId: async (_c: unknown, wireId: string) => {
    const s = sessions.get(wireId);
    if (!s) return null;
    return { ...s, key_is_active: keys.get(s.key_id)?.is_active ?? false };
  },
}));

let app: Hono;
let resetLiveSessionLimits: () => void;
let resetLiveSessionLookupLimits: () => void;
let resetLiveRegionLimits: () => void;
let logged: string[] = [];
const consoleSpies: ReturnType<typeof spyOn>[] = [];

beforeAll(async () => {
  const { liveSessionRoutes } = await import("@/modules/live-sessions/routes");
  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  ({ resetLiveSessionLimits } = await import("./sessions"));
  ({ resetLiveRegionLimits } = await import("./regions"));
  ({ resetLiveSessionLookupLimits } = await import("@/modules/ingest-nodes/live-sessions"));
  app = new Hono();
  // Stands in for supabaseMiddleware(): a request client whose getUser()
  // knows the `user-<n>` tokens.
  app.use("/api/live/*", async (c, next) => {
    const token = c.req.header("Authorization")?.replace(/^Bearer /, "");
    const n = token?.match(/^user-(\d+)$/)?.[1];
    c.set("supabase", {
      auth: {
        getUser: async () =>
          n
            ? { data: { user: { id: userId(Number(n)) } }, error: null }
            : { data: { user: null }, error: { status: 401, code: "bad_jwt" } },
      },
    } as never);
    await next();
  });
  app.route("/api/live", liveSessionRoutes);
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
  keys = new Map([
    ["4e440000-0000-4000-8000-0000000000a1", { id: "4e440000-0000-4000-8000-0000000000a1", user_id: USER_A, stream_key: "sk-a-Zq81", is_active: true }],
    ["4e440000-0000-4000-8000-0000000000a2", { id: "4e440000-0000-4000-8000-0000000000a2", user_id: USER_A, stream_key: "sk-a2-Zq81", is_active: true }],
    ["4e440000-0000-4000-8000-0000000000b1", { id: "4e440000-0000-4000-8000-0000000000b1", user_id: USER_B, stream_key: "sk-b-Zq81", is_active: true }],
    ["4e440000-0000-4000-8000-0000000000a9", { id: "4e440000-0000-4000-8000-0000000000a9", user_id: USER_A, stream_key: "sk-off-Zq81", is_active: false }],
  ]);
  sessions = new Map();
  planHolders = new Set([USER_A, USER_B]);
  ownerLookups = 0;
  keyListError = null;
  createError = null;
  takenWireIds = 0;
  renewError = null;
  renewCalls = 0;
  createLifetimes = [];
  afterOwnerLookup = null;
  nodeRows = [];
  nodeListError = null;
  nodeListCalls = 0;
  pluginNodeIds = new Map();
  pluginNodeReadFails = false;
  pluginNodeReads = 0;
  logged = [];
  resetLiveSessionLimits();
  resetLiveRegionLimits();
  resetLiveSessionLookupLimits();
  const { env } = await import("@/env");
  (env as Record<string, unknown>).LIVE_INGEST_ENDPOINTS = ENDPOINTS;
  (env as Record<string, unknown>).LIVE_LATENCY_MS = 2000;
  (env as Record<string, unknown>).LIVE_MAX_LATENCY_MS = 5000;
  (env as Record<string, unknown>).LIVE_SESSION_LIFETIME_S = 86400;
});

afterEach(() => {
  setSystemTime();
});

let ipCounter = 0;
/** A fresh client IP per call unless one is given, so per-IP limits stay out of the way. */
const nextIp = () => `198.51.100.${(ipCounter++ % 250) + 1}`;

function create(body: unknown, opts: { user?: number | null; ip?: string; ua?: string } = {}) {
  const user = opts.user === undefined ? 1 : opts.user;
  return app.request("/api/live/sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": opts.ip ?? nextIp(),
      ...(user !== null ? { Authorization: `Bearer user-${user}` } : {}),
      ...(opts.ua ? { "User-Agent": opts.ua } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const end = (sessionId: string, user: number | null = 1) =>
  app.request(`/api/live/sessions/${sessionId}/end`, {
    method: "POST",
    headers: user !== null ? { Authorization: `Bearer user-${user}` } : {},
  });
const renew = (sessionId: string, user: number | null = 1) =>
  app.request(`/api/live/sessions/${sessionId}/renew`, {
    method: "POST",
    headers: user !== null ? { Authorization: `Bearer user-${user}` } : {},
  });
const lookup = (sessionId: string) =>
  app.request(`/api/ingest-nodes/live-sessions/${sessionId}`, { headers: { Authorization: `Bearer ${NODE_KEY}` } });

type Created = {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  stream_key_id: string;
  ingest: unknown;
  region: string | null;
  expires_at: string;
  expires_in: number;
  latency_ms: number;
  latency_max_ms?: number;
};
const createOk = async (keyId = KEY_A1, user = 1) => {
  const res = await create({ stream_key_id: keyId }, { user });
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
};

describe("POST /api/live/sessions", () => {
  it("opens a session: wire id, 32-byte secret, protocol version, ingest addresses, expiry", async () => {
    setSystemTime(new Date("2026-11-20T11:00:00.000Z"));
    const res = await create({ stream_key_id: KEY_A1 }, { ip: "203.0.113.7" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Created;
    expect(Object.keys(body).sort()).toEqual(["expires_at", "expires_in", "ingest", "latency_ms", "protocol_version", "region", "session_id", "session_secret", "stream_key_id"]);
    expect(body.session_id).toMatch(/^[0-9a-f]{16}$/);
    expect(body.session_id).not.toBe("0000000000000000");
    expect(body.session_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(body.session_secret, "base64url")).toHaveLength(32);
    expect(body.protocol_version).toBe(1);
    expect(body.ingest).toEqual(ENDPOINTS);
    expect(body.region).toBeNull();
    expect(body.expires_at).toBe("2026-11-21T11:00:00.000Z");
    expect(body.expires_in).toBe(86400);
    expect(body.latency_ms).toBe(2000);
    expect(createLifetimes).toEqual([86400]);

    const row = sessions.get(body.session_id)!;
    expect(row).toMatchObject({ user_id: USER_A, key_id: "4e440000-0000-4000-8000-0000000000a1", protocol_version: 1, created_ip: "203.0.113.7" });
    // Stored encrypted, never as plaintext.
    expect(JSON.stringify(row)).not.toContain(body.session_secret);
    const { decryptToken } = await import("@repo/supabase/crypto");
    expect(decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag)).toBe(body.session_secret);
  });

  it("passes LIVE_SESSION_LIFETIME_S to the database and states expires_in", async () => {
    setSystemTime(new Date("2026-11-20T11:00:00.000Z"));
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_SESSION_LIFETIME_S = 600;
    const body = await createOk();
    expect(createLifetimes).toEqual([600]);
    expect(body.expires_at).toBe("2026-11-20T11:10:00.000Z");
    expect(body.expires_in).toBe(600);
  });

  it("gives every session its own id and secret", async () => {
    const first = await createOk(KEY_A1);
    const second = await createOk(KEY_A2);
    expect(first.session_id).not.toBe(second.session_id);
    expect(first.session_secret).not.toBe(second.session_secret);
  });

  it("the ingest node gets the same secret and latency budget back", async () => {
    setSystemTime(new Date("2026-11-20T11:00:00.000Z"));
    const created = await createOk();
    const res = await lookup(created.session_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      session_id: created.session_id,
      session_secret: created.session_secret,
      protocol_version: 1,
      user_id: USER_A,
      stream_key_id: "4e440000-0000-4000-8000-0000000000a1",
      output_keys: ["out-1"],
      created_at: "2026-11-20T11:00:00.000Z",
      expires_at: created.expires_at,
      latency_ms: created.latency_ms,
    });
  });

  it("without latency_ms both ends get LIVE_LATENCY_MS, stored with the session", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_LATENCY_MS = 4000;
    const created = await createOk();
    expect(created.latency_ms).toBe(4000);
    expect(sessions.get(created.session_id)!.latency_ms).toBe(4000);
    // A later env change doesn't move a session's budget.
    (env as Record<string, unknown>).LIVE_LATENCY_MS = 1000;
    const looked = (await (await lookup(created.session_id)).json()) as { latency_ms: number };
    expect(looked.latency_ms).toBe(4000);
  });

  it("takes the phone's latency_ms from 800 up to LIVE_MAX_LATENCY_MS, and both ends get it", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_MAX_LATENCY_MS = 10000;
    for (const ms of [800, 3500, 10000]) {
      const res = await create({ stream_key_id: KEY_A1, latency_ms: ms });
      expect(res.status).toBe(201);
      const created = (await res.json()) as Created;
      expect(created.latency_ms).toBe(ms);
      expect(sessions.get(created.session_id)!.latency_ms).toBe(ms);
      const looked = (await (await lookup(created.session_id)).json()) as { latency_ms: number };
      expect(looked.latency_ms).toBe(ms);
    }
  });

  it("caps latency_ms above LIVE_MAX_LATENCY_MS to it, still opens the session", async () => {
    const res = await create({ stream_key_id: KEY_A1, latency_ms: 8000 });
    expect(res.status).toBe(201);
    const created = (await res.json()) as Created;
    expect(created.latency_ms).toBe(5000);
    expect(sessions.get(created.session_id)!.latency_ms).toBe(5000);
  });

  it("400 with a clear message for latency_ms outside 800..10000 or not whole", async () => {
    for (const latency_ms of [799, 10001, 2000.5, "2000", null, 0, -1]) {
      const res = await create({ stream_key_id: KEY_A1, latency_ms });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "latency_ms must be a whole number of milliseconds, 800-10000" });
    }
    expect(sessions.size).toBe(0);
  });

  describe("auto-grow ceiling latency_max_ms (SWIRL-393)", () => {
    const createdWith = async (body: Record<string, unknown>) => {
      const res = await create({ stream_key_id: KEY_A1, ...body });
      expect(res.status).toBe(201);
      const created = (await res.json()) as Created;
      const looked = (await (await lookup(created.session_id)).json()) as Record<string, unknown>;
      return { created, looked, row: sessions.get(created.session_id)! };
    };

    it("absent: no latency_max_ms in the answer, the row or the lookup", async () => {
      const { created, looked, row } = await createdWith({ latency_ms: 2000 });
      expect(created).not.toHaveProperty("latency_max_ms");
      expect(row.latency_max_ms).toBeNull();
      expect(looked).not.toHaveProperty("latency_max_ms");
    });

    it("10000 with LIVE_MAX_LATENCY_MS 10000: both ends get 10000", async () => {
      const { env } = await import("@/env");
      (env as Record<string, unknown>).LIVE_MAX_LATENCY_MS = 10000;
      const { created, looked, row } = await createdWith({ latency_ms: 2000, latency_max_ms: 10000 });
      expect(created.latency_ms).toBe(2000);
      expect(created.latency_max_ms).toBe(10000);
      expect(row.latency_max_ms).toBe(10000);
      expect(looked).toMatchObject({ latency_ms: 2000, latency_max_ms: 10000 });
    });

    it("is capped to LIVE_MAX_LATENCY_MS", async () => {
      const { created, looked } = await createdWith({ latency_ms: 2000, latency_max_ms: 10000 });
      expect(created.latency_max_ms).toBe(5000);
      expect(looked.latency_max_ms).toBe(5000);
    });

    it("works without latency_ms (the LIVE_LATENCY_MS default is the start)", async () => {
      const { created } = await createdWith({ latency_max_ms: 4000 });
      expect(created).toMatchObject({ latency_ms: 2000, latency_max_ms: 4000 });
    });

    it("no grant when the cap leaves nothing above latency_ms", async () => {
      for (const body of [
        { latency_ms: 8000, latency_max_ms: 10000 }, // both capped to 5000
        { latency_ms: 5000, latency_max_ms: 9000 },
        { latency_ms: 3000, latency_max_ms: 3000 },
      ]) {
        const { created, looked, row } = await createdWith(body);
        expect(created).not.toHaveProperty("latency_max_ms");
        expect(row.latency_max_ms).toBeNull();
        expect(looked).not.toHaveProperty("latency_max_ms");
      }
    });

    it("400 naming latency_max_ms when it is below latency_ms or outside 800..10000", async () => {
      for (const body of [
        { latency_ms: 3000, latency_max_ms: 2999 },
        { latency_max_ms: 799 },
        { latency_max_ms: 10001 },
        { latency_max_ms: 5000.5 },
        { latency_max_ms: "5000" },
        { latency_max_ms: null },
      ]) {
        const res = await create({ stream_key_id: KEY_A1, ...body });
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: "latency_max_ms must be a whole number of milliseconds, 800-10000, and not below latency_ms",
        });
      }
      expect(sessions.size).toBe(0);
    });

    it("a bad latency_ms still gets the latency_ms message", async () => {
      const res = await create({ stream_key_id: KEY_A1, latency_ms: 10001, latency_max_ms: 799 });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "latency_ms must be a whole number of milliseconds, 800-10000" });
    });
  });

  it("a row from before the latency column gets LIVE_LATENCY_MS in the lookup", async () => {
    const created = await createOk();
    sessions.get(created.session_id)!.latency_ms = null;
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_LATENCY_MS = 3000;
    const looked = (await (await lookup(created.session_id)).json()) as { latency_ms: number };
    expect(looked.latency_ms).toBe(3000);
  });

  it("revokes the key's previous session, not the user's other keys' sessions", async () => {
    const other = await createOk(KEY_A2);
    const first = await createOk(KEY_A1);
    const second = await createOk(KEY_A1);
    expect(sessions.get(first.session_id)!.revoked_at).not.toBeNull();
    expect((await lookup(first.session_id)).status).toBe(404);
    expect((await lookup(second.session_id)).status).toBe(200);
    expect((await lookup(other.session_id)).status).toBe(200);
  });

  it("needs a signed-in user", async () => {
    expect((await create({ stream_key_id: KEY_A1 }, { user: null })).status).toBe(401);
    const res = await app.request("/api/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer not-a-token" },
      body: JSON.stringify({ stream_key_id: KEY_A1 }),
    });
    expect(res.status).toBe(401);
    expect(ownerLookups).toBe(0);
  });

  it("refuses a bad body before looking anything up", async () => {
    expect((await create(null)).status).toBe(400);
    expect((await create({ stream_key_id: "" })).status).toBe(400);
    expect((await create({ stream_key_id: "sk-a-Zq81" })).status).toBe(400);
    expect((await create({ stream_key_id: 42 })).status).toBe(400);
    expect((await create("{not json")).status).toBe(400);
    expect(ownerLookups).toBe(0);
  });

  it("gives one answer for an unknown, inactive, plan-less or someone else's key", async () => {
    const answers = [];
    for (const [keyId, user] of [
      [guessId(1), 1],
      [KEY_OFF, 1],
      [KEY_B1, 1], // user B's key, user A asking
    ] as const) {
      const res = await create({ stream_key_id: keyId }, { user });
      answers.push([res.status, await res.json()]);
    }
    planHolders.delete(USER_B);
    const res = await create({ stream_key_id: KEY_B1 }, { user: 2 });
    answers.push([res.status, await res.json()]);
    for (const answer of answers) expect(answer).toEqual([403, { error: "Invalid stream key", code: "invalid_key" }]);
    expect(sessions.size).toBe(0);
  });

  it("403 when the key is rotated between the check and the insert", async () => {
    afterOwnerLookup = () => {
      keys.get("4e440000-0000-4000-8000-0000000000a1")!.stream_key = "rotated";
    };
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Invalid stream key", code: "invalid_key" });
    expect(sessions.size).toBe(0);
  });

  it("503 when no ingest endpoint is configured", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_INGEST_ENDPOINTS = [];
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(503);
    expect(ownerLookups).toBe(0);
    expect(sessions.size).toBe(0);
  });

  it("retries a taken wire id", async () => {
    takenWireIds = 2;
    await createOk();
    expect(sessions.size).toBe(1);
  });

  it("500 with a generic message when the database fails", async () => {
    createError = "XX000";
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not start the session" });
  });
});

const EU = { id: "eu-west", label: "EU West", sort: 10, active: true };
const US = { id: "us-east", label: "US East", sort: 20, active: true };
/** A live ingest_nodes row in `region`; `extra` breaks one of the rules. */
/** A stable uuid per node name, so a session's node_id can name a test node. */
const nodeId = (name: string) => `aaaa0000-0000-4000-8000-${Buffer.from(name).toString("hex").padStart(12, "0").slice(-12)}`;
const nodeRow = (name: string, region: LiveIngestNodeRow["region"], extra: Partial<LiveIngestNodeRow> = {}): LiveIngestNodeRow => ({
  id: nodeId(name),
  name,
  status: "linked",
  maintenance: false,
  public_hostname: `${name}.ingest.example.test`,
  public_ip: null,
  live_port: 7000,
  plugin_host: null,
  plugin_port: null,
  region,
  ...extra,
});
const listRegions = (user: number | null = 1) =>
  app.request("/api/live/regions", { headers: user !== null ? { Authorization: `Bearer user-${user}` } : {} });

describe("POST /api/live/sessions picks the account's key (SWIRL-400)", () => {
  const removeKeys = (...ids: string[]) => ids.forEach((id) => keys.delete(id));

  it("with the user's own key id: that key, its value passed on for the race guard", async () => {
    const created = await createOk(KEY_A2);
    expect(created.stream_key_id).toBe(KEY_A2);
    expect(sessions.get(created.session_id)).toMatchObject({ key_id: KEY_A2, stream_key_at_create: "sk-a2-Zq81" });
  });

  it("without an id and one active key: that key", async () => {
    removeKeys(KEY_A2);
    const res = await create({});
    expect(res.status).toBe(201);
    const { session_id, stream_key_id } = (await res.json()) as Created;
    expect(stream_key_id).toBe(KEY_A1);
    expect(sessions.get(session_id)!.key_id).toBe(KEY_A1);
  });

  it("without an id and no active key: 422 no_key (an inactive key doesn't count)", async () => {
    removeKeys(KEY_A1, KEY_A2);
    const res = await create({});
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "No ingest key on this account", code: "no_key" });
    expect(sessions.size).toBe(0);
  });

  it("without an id and two active keys: 422 key_required; an old build's raw stream_key is ignored", async () => {
    for (const body of [{}, { stream_key: "sk-a-Zq81" }]) {
      const res = await create(body);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "Pick an ingest key", code: "key_required" });
    }
    expect(sessions.size).toBe(0);
  });

  it("no_key and key_required don't count as invalid-key guesses", async () => {
    // 7 s apart, so the per-minute create limit stays out of the way.
    const t0 = new Date("2026-11-20T14:00:00.000Z").getTime();
    for (let i = 0; i < 12; i++) {
      setSystemTime(new Date(t0 + i * 7000));
      expect((await create({}, { ip: "203.0.113.80" })).status).toBe(422);
    }
    setSystemTime(new Date(t0 + 12 * 7000));
    expect((await create({ stream_key_id: KEY_A1 }, { ip: "203.0.113.80" })).status).toBe(201);
  });

  it("without a plan: invalid_key with two, one or no active keys", async () => {
    planHolders.delete(USER_A);
    for (const remove of [[], [KEY_A2], [KEY_A1]]) {
      removeKeys(...remove);
      const res = await create({});
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "Invalid stream key", code: "invalid_key" });
    }
    expect(keys.has(KEY_A1) || keys.has(KEY_A2)).toBe(false);
  });

  it("500 with a generic message when the key list fails", async () => {
    keyListError = "XX000";
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not start the session" });
  });
});

describe("GET /api/live/keys", () => {
  const listKeys = (user: number | null = 1) =>
    app.request("/api/live/keys", { headers: user !== null ? { Authorization: `Bearer user-${user}` } : {} });

  it("lists the user's own active keys, id and label only, never the key value", async () => {
    const res = await listKeys();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      keys: [
        { id: KEY_A1, label: "Key a1" },
        { id: KEY_A2, label: "Key a2" },
      ],
    });
    for (const k of keys.values()) expect(text).not.toContain(k.stream_key);
    expect(text).not.toContain("stream_key");
  });

  it("an account without active keys gets an empty list", async () => {
    expect(await (await listKeys(3)).json()).toEqual({ keys: [] });
  });

  it("needs a signed-in user", async () => {
    expect((await listKeys(null)).status).toBe(401);
    const res = await app.request("/api/live/keys", { headers: { Authorization: "Bearer not-a-token" } });
    expect(res.status).toBe(401);
    expect(ownerLookups).toBe(0);
  });

  it("limits listing to 30 a minute per user", async () => {
    for (let i = 0; i < 30; i++) expect((await listKeys()).status).toBe(200);
    const res = await listKeys();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await listKeys(2)).status).toBe(200);
  });

  it("500 with a generic message when the database fails", async () => {
    keyListError = "XX000";
    const res = await listKeys();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not list the keys" });
  });
});

describe("GET /api/live/regions", () => {
  it("no live nodes: no regions, no default", async () => {
    const res = await listRegions();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ regions: [], default: null });
  });

  it("orders regions by sort then id, pings each region's lowest-named node, first region is the default", async () => {
    const ap = { id: "ap-south", label: "AP South", sort: 20, active: true };
    nodeRows = [nodeRow("us-2", US), nodeRow("eu-b", EU), nodeRow("eu-a", EU, { public_hostname: null, public_ip: "203.0.113.9", live_port: 7100 }), nodeRow("ap-1", ap)];
    const res = await listRegions();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      regions: [
        { id: "eu-west", label: "EU West", ping: { host: "203.0.113.9", port: 7100 } },
        { id: "ap-south", label: "AP South", ping: { host: "ap-1.ingest.example.test", port: 7000 } },
        { id: "us-east", label: "US East", ping: { host: "us-2.ingest.example.test", port: 7000 } },
      ],
      default: "eu-west",
    });
  });

  it("hides inactive regions and regions whose nodes aren't live", async () => {
    nodeRows = [
      nodeRow("off-1", { id: "off", label: "Off", sort: 0, active: false }),
      nodeRow("eu-noport", EU, { live_port: null }),
      nodeRow("eu-nohost", EU, { public_hostname: null, public_ip: null }),
      nodeRow("eu-pending", EU, { status: "pending" }),
      nodeRow("eu-maint", EU, { maintenance: true }),
      nodeRow("noregion", null),
      nodeRow("us-1", US),
    ];
    expect(await (await listRegions()).json()).toEqual({
      regions: [{ id: "us-east", label: "US East", ping: { host: "us-1.ingest.example.test", port: 7000 } }],
      default: "us-east",
    });
  });

  it("needs a signed-in user", async () => {
    expect((await listRegions(null)).status).toBe(401);
    expect(nodeListCalls).toBe(0);
  });

  it("403 without Live access, before reading the nodes", async () => {
    nodeRows = [nodeRow("eu-1", EU)];
    planHolders.delete(USER_A);
    const res = await listRegions(1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This account has no access to StreamWizard Live" });
    expect(nodeListCalls).toBe(0);
    expect((await listRegions(2)).status).toBe(200);
  });

  it("limits listing to 30 a minute per user", async () => {
    for (let i = 0; i < 30; i++) expect((await listRegions(1)).status).toBe(200);
    const res = await listRegions(1);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await listRegions(2)).status).toBe(200);
  });

  it("500 with a generic message when the database fails", async () => {
    nodeListError = "connection refused to db.internal";
    const res = await listRegions();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not list the regions" });
  });
});

describe("pickIngestTarget", () => {
  it("random 0 takes the region's first node, random 0.999 its last", async () => {
    const { pickIngestTarget } = await import("./regions");
    const nodes = realRegions.liveNodesFromRows([nodeRow("us-1", US), nodeRow("eu-3", EU), nodeRow("eu-1", EU), nodeRow("eu-2", EU)]);
    const host = (random: () => number) => pickIngestTarget(nodes, "eu-west", random).ingest[0]?.host;
    expect(host(() => 0)).toBe("eu-1.ingest.example.test");
    expect(host(() => 0.999)).toBe("eu-3.ingest.example.test");
    expect(pickIngestTarget(nodes, "us-east", () => 0.999)).toEqual({
      region: "us-east",
      ingest: [{ host: "us-1.ingest.example.test", port: 7000 }],
      node_id: nodeId("us-1"),
    });
  });
});

describe("POST /api/live/sessions with ingest regions", () => {
  beforeEach(() => {
    nodeRows = [nodeRow("eu-1", EU), nodeRow("eu-2", EU), nodeRow("us-1", US)];
  });
  const createIn = async (region?: string) => {
    const res = await create(region === undefined ? { stream_key_id: KEY_A1 } : { stream_key_id: KEY_A1, region });
    expect(res.status).toBe(201);
    return (await res.json()) as Created;
  };

  it("a known region gets one of its nodes", async () => {
    const body = await createIn("us-east");
    expect(body.region).toBe("us-east");
    expect(body.ingest).toEqual([{ host: "us-1.ingest.example.test", port: 7000 }]);
  });

  it("never picks a node in maintenance", async () => {
    nodeRows = [nodeRow("eu-maint", EU, { maintenance: true }), nodeRow("eu-1", EU)];
    for (let i = 0; i < 6; i++) {
      resetLiveSessionLimits();
      expect((await createIn("eu-west")).ingest).toEqual([{ host: "eu-1.ingest.example.test", port: 7000 }]);
    }
  });

  it("picks among the region's nodes only", async () => {
    const hosts = new Set<string>();
    for (let i = 0; i < 8; i++) {
      resetLiveSessionLimits();
      const body = await createIn("eu-west");
      expect(body.region).toBe("eu-west");
      hosts.add((body.ingest as { host: string }[])[0]!.host);
    }
    for (const host of hosts) expect(["eu-1.ingest.example.test", "eu-2.ingest.example.test"]).toContain(host);
  });

  it("an unknown or absent region gets the default region", async () => {
    for (const region of ["mars-1", undefined]) {
      resetLiveSessionLimits();
      const body = await createIn(region);
      expect(body.region).toBe("eu-west");
      expect(body.ingest).toHaveLength(1);
    }
  });

  it("no live node in the database: LIVE_INGEST_ENDPOINTS and no region, also when a region is asked", async () => {
    nodeRows = [nodeRow("eu-noport", EU, { live_port: null })];
    const body = await createIn("eu-west");
    expect(body.region).toBeNull();
    expect(body.ingest).toEqual(ENDPOINTS);
  });

  it("live nodes win over LIVE_INGEST_ENDPOINTS; with neither it is 503", async () => {
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_INGEST_ENDPOINTS = [];
    expect((await createIn()).region).toBe("eu-west");
    nodeRows = [];
    expect((await create({ stream_key_id: KEY_A1 })).status).toBe(503);
  });

  it("refuses a malformed region like any bad body", async () => {
    expect((await create({ stream_key_id: KEY_A1, region: "EU West" })).status).toBe(400);
    expect(nodeListCalls).toBe(0);
    expect(ownerLookups).toBe(0);
  });

  it("500 when the node list fails, before the key lookup", async () => {
    nodeListError = "boom";
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not start the session" });
    expect(ownerLookups).toBe(0);
  });
});

describe("POST /api/live/sessions follows the OBS plugin's node (SWIRL-418)", () => {
  beforeEach(() => {
    nodeRows = [nodeRow("eu-1", EU), nodeRow("eu-2", EU), nodeRow("us-1", US)];
  });
  const createIn = async (region: string) => {
    const res = await create({ stream_key_id: KEY_A1, region });
    expect(res.status).toBe(201);
    return (await res.json()) as Created;
  };

  it("the plugin's live node wins over the asked region; the session stores it", async () => {
    pluginNodeIds.set(USER_A, [nodeId("us-1")]);
    const body = await createIn("eu-west");
    expect(body.region).toBe("us-east");
    expect(body.ingest).toEqual([{ host: "us-1.ingest.example.test", port: 7000 }]);
    expect(sessions.get(body.session_id)!.node_id).toBe(nodeId("us-1"));
  });

  it("skips plugin nodes that are no longer live, takes the next one", async () => {
    nodeRows = [nodeRow("eu-1", EU), nodeRow("us-1", US)];
    pluginNodeIds.set(USER_A, [nodeId("gone"), nodeId("eu-1")]);
    const body = await createIn("us-east");
    expect(body.region).toBe("eu-west");
    expect(sessions.get(body.session_id)!.node_id).toBe(nodeId("eu-1"));
  });

  it("follows the plugin onto a node in maintenance: maintenance never splits a running account", async () => {
    nodeRows = [nodeRow("eu-1", EU), nodeRow("eu-maint", EU, { maintenance: true }), nodeRow("us-1", US)];
    pluginNodeIds.set(USER_A, [nodeId("eu-maint")]);
    const body = await createIn("us-east");
    expect(body.region).toBe("eu-west");
    expect(sessions.get(body.session_id)!.node_id).toBe(nodeId("eu-maint"));
  });

  it("no open plugin session: a node in maintenance takes no new account", async () => {
    nodeRows = [nodeRow("eu-maint", EU, { maintenance: true }), nodeRow("eu-1", EU)];
    for (let i = 0; i < 5; i++) {
      const body = await createIn("eu-west");
      expect(sessions.get(body.session_id)!.node_id).toBe(nodeId("eu-1"));
    }
  });

  it("no plugin on a live node: the asked region, as before; the session stores the picked node", async () => {
    pluginNodeIds.set(USER_A, [nodeId("gone")]);
    pluginNodeIds.set(USER_B, [nodeId("eu-1")]);
    const body = await createIn("us-east");
    expect(body.region).toBe("us-east");
    expect(sessions.get(body.session_id)!.node_id).toBe(nodeId("us-1"));
  });

  it("LIVE_INGEST_ENDPOINTS fallback: node_id null, plugin sessions not read", async () => {
    nodeRows = [];
    const body = await createIn("eu-west");
    expect(body.ingest).toEqual(ENDPOINTS);
    expect(sessions.get(body.session_id)!.node_id).toBeNull();
    expect(pluginNodeReads).toBe(0);
  });

  it("500 when the plugin sessions can't be read, before the key lookup", async () => {
    pluginNodeReadFails = true;
    const res = await create({ stream_key_id: KEY_A1 });
    expect(res.status).toBe(500);
    expect(ownerLookups).toBe(0);
  });
});

describe("rate limits", () => {
  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    const retryAfter = Number(res.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    return retryAfter;
  };

  // Spaced 7 s apart, so the per-minute create limit stays out of the way and
  // only the 10-minute invalid-key limit counts.
  const T0 = new Date("2026-11-20T12:00:00.000Z").getTime();
  let clock = T0;
  const tick = () => {
    clock += 7000;
    setSystemTime(new Date(clock));
  };
  const spacedCreate = (body: unknown, opts?: { user?: number | null; ip?: string }) => {
    tick();
    return create(body, opts);
  };

  it("a user who keeps trying invalid keys is blocked, also for valid ones, until the window ends", async () => {
    clock = T0 - 7000;
    for (let i = 0; i < 10; i++) expect((await spacedCreate({ stream_key_id: guessId(i) })).status).toBe(403);
    // First guess at T0, this attempt 70 s later.
    const retryAfter = await expect429(await spacedCreate({ stream_key_id: KEY_A1 }));
    expect(retryAfter).toBe(600 - 70);
    // Another user is not affected.
    expect((await create({ stream_key_id: KEY_B1 }, { user: 2 })).status).toBe(201);
    setSystemTime(new Date(T0 + 10 * 60 * 1000 + 1000));
    expect((await create({ stream_key_id: KEY_A1 })).status).toBe(201);
  });

  it("invalid keys from one IP are limited across users", async () => {
    for (let i = 0; i < 20; i++) {
      expect((await create({ stream_key_id: guessId(i) }, { user: 100 + i, ip: "203.0.113.50" })).status).toBe(403);
    }
    await expect429(await create({ stream_key_id: KEY_B1 }, { user: 2, ip: "203.0.113.50" }));
    expect((await create({ stream_key_id: KEY_B1 }, { user: 2, ip: "203.0.113.51" })).status).toBe(201);
  });

  it("valid keys give their invalid-key attempt back", async () => {
    clock = T0 - 7000;
    for (let i = 0; i < 9; i++) expect((await spacedCreate({ stream_key_id: guessId(i) })).status).toBe(403);
    expect((await spacedCreate({ stream_key_id: KEY_A1 })).status).toBe(201);
    expect((await spacedCreate({ stream_key_id: guessId(98) })).status).toBe(403);
    await expect429(await spacedCreate({ stream_key_id: guessId(99) }));
  });

  it("parallel guesses can't slip past the limit", async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => create({ stream_key_id: guessId(i) }, { user: 200 + i, ip: "203.0.113.70" })),
    );
    expect(results.filter((r) => r.status === 403)).toHaveLength(20);
    expect(results.filter((r) => r.status === 429)).toHaveLength(5);
    expect(ownerLookups).toBe(20);
  });

  it("limits creates per stream key", async () => {
    for (let i = 0; i < 5; i++) await createOk(KEY_A1);
    await expect429(await create({ stream_key_id: KEY_A1 }));
    await createOk(KEY_A2);
  });

  it("limits creates per user, and lets them through again a minute later", async () => {
    setSystemTime(new Date("2026-11-20T13:00:00.000Z"));
    for (let i = 0; i < 5; i++) await createOk(KEY_A1);
    for (let i = 0; i < 5; i++) await createOk(KEY_A2);
    const retryAfter = await expect429(await create({ stream_key_id: KEY_A2 }));
    expect(retryAfter).toBe(60);
    expect((await create({ stream_key_id: KEY_B1 }, { user: 2 })).status).toBe(201);
    setSystemTime(new Date("2026-11-20T13:01:01.000Z"));
    await createOk(KEY_A2);
  });

  it("limits creates per IP across users", async () => {
    for (let i = 0; i < 30; i++) {
      const id = `4e440000-0000-4000-8000-${String(500 + i).padStart(12, "0")}`;
      keys.set(id, { id, user_id: userId(500 + i), stream_key: `key-${500 + i}`, is_active: true });
      planHolders.add(userId(500 + i));
      expect((await create({ stream_key_id: id }, { user: 500 + i, ip: "203.0.113.60" })).status).toBe(201);
    }
    await expect429(await create({ stream_key_id: KEY_A1 }, { ip: "203.0.113.60" }));
    expect((await create({ stream_key_id: KEY_A1 }, { ip: "203.0.113.61" })).status).toBe(201);
  });
});

describe("POST /api/live/sessions/:session_id/renew", () => {
  type Renewed = { session_id: string; expires_at: string; expires_in: number };
  const T0 = new Date("2026-11-20T11:00:00.000Z").getTime();

  it("moves the expiry to now plus the lifetime; the ingest node sees it, with the same secret", async () => {
    setSystemTime(new Date(T0));
    const created = await createOk();
    expect(created.expires_at).toBe("2026-11-21T11:00:00.000Z");

    setSystemTime(new Date(T0 + 20 * 60 * 60 * 1000));
    const res = await renew(created.session_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Renewed;
    expect(body).toEqual({ session_id: created.session_id, expires_at: "2026-11-22T07:00:00.000Z", expires_in: 86400 });

    // Past the original 24 hours the node still serves it.
    setSystemTime(new Date(T0 + 30 * 60 * 60 * 1000));
    const looked = await lookup(created.session_id);
    expect(looked.status).toBe(200);
    const node = (await looked.json()) as { session_secret: string; expires_at: string };
    expect(node.session_secret).toBe(created.session_secret);
    expect(node.expires_at).toBe(body.expires_at);
  });

  it("slides: never more than one lifetime ahead, also after many renewals", async () => {
    setSystemTime(new Date(T0));
    const { session_id } = await createOk();
    for (let i = 0; i < 3; i++) expect((await renew(session_id)).status).toBe(200);
    const body = (await (await renew(session_id)).json()) as Renewed;
    expect(body.expires_at).toBe("2026-11-21T11:00:00.000Z");
    expect(body.expires_in).toBe(86400);
  });

  it("uses LIVE_SESSION_LIFETIME_S", async () => {
    setSystemTime(new Date(T0));
    const { env } = await import("@/env");
    (env as Record<string, unknown>).LIVE_SESSION_LIFETIME_S = 3600;
    const { session_id } = await createOk();
    setSystemTime(new Date(T0 + 30 * 60 * 1000));
    const body = (await (await renew(session_id)).json()) as Renewed;
    expect(body).toEqual({ session_id, expires_at: "2026-11-20T12:30:00.000Z", expires_in: 3600 });
  });

  it("one 404 for unknown, malformed, someone else's, ended, revoked, expired, key off and plan-less", async () => {
    setSystemTime(new Date(T0));
    const own = await createOk(KEY_A1);
    const ended = await createOk(KEY_A2);
    await end(ended.session_id);
    const revoked = await createOk(KEY_B1, 2);
    const current = await createOk(KEY_B1, 2); // revokes the previous one
    const keyOff = await createOk(KEY_A2); // a new session for the ended one's key
    keys.get("4e440000-0000-4000-8000-0000000000a2")!.is_active = false;
    const answers: [number, unknown][] = [];
    const record = async (res: Response) => answers.push([res.status, await res.json()]);

    await record(await renew("00000000000000ff"));
    await record(await renew("not-a-wire-id"));
    await record(await renew("0000000000000000"));
    await record(await renew("9F3C2A71E04B5D18"));
    await record(await renew(own.session_id, 2)); // user B asking for A's session
    await record(await renew(ended.session_id));
    await record(await renew(revoked.session_id, 2));
    await record(await renew(keyOff.session_id));
    planHolders.delete(USER_B);
    await record(await renew(current.session_id, 2));
    planHolders.add(USER_B);
    setSystemTime(new Date(T0 + 24 * 60 * 60 * 1000));
    await record(await renew(own.session_id));

    expect(answers).toHaveLength(10);
    for (const answer of answers) expect(answer).toEqual([404, { error: "Session not found" }]);
    // Nothing moved.
    expect(sessions.get(own.session_id)!.expires_at).toBe("2026-11-21T11:00:00.000+00:00");
    expect(sessions.get(current.session_id)!.expires_at).toBe("2026-11-21T11:00:00.000+00:00");
  });

  it("needs a signed-in user", async () => {
    const { session_id, expires_at } = await createOk();
    expect((await renew(session_id, null)).status).toBe(401);
    const res = await app.request(`/api/live/sessions/${session_id}/renew`, { method: "POST", headers: { Authorization: "Bearer not-a-token" } });
    expect(res.status).toBe(401);
    expect(renewCalls).toBe(0);
    expect(new Date(sessions.get(session_id)!.expires_at).toISOString()).toBe(expires_at);
  });

  it("limits renewals to 10 a minute per user", async () => {
    setSystemTime(new Date(T0));
    const { session_id } = await createOk();
    for (let i = 0; i < 10; i++) expect((await renew(session_id)).status).toBe(200);
    setSystemTime(new Date(T0 + 15 * 1000));
    const res = await renew(session_id);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("45");
    expect(await res.json()).toEqual({ error: "Too many attempts. Try again later." });
    expect(renewCalls).toBe(10);
    // Misses count too.
    expect((await renew("00000000000000ff")).status).toBe(429);
    // Another user is not affected.
    const other = await createOk(KEY_B1, 2);
    expect((await renew(other.session_id, 2)).status).toBe(200);
    setSystemTime(new Date(T0 + 61 * 1000));
    expect((await renew(session_id)).status).toBe(200);
  });

  it("500 with a generic message when the database fails", async () => {
    const { session_id } = await createOk();
    renewError = "XX000";
    const res = await renew(session_id);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not renew the session" });
  });
});

describe("POST /api/live/sessions/:session_id/end", () => {
  it("ends the owner's session; the ingest node stops getting it", async () => {
    const { session_id } = await createOk();
    const res = await end(session_id);
    expect(res.status).toBe(204);
    expect(sessions.get(session_id)!.ended_at).not.toBeNull();
    expect((await lookup(session_id)).status).toBe(404);
  });

  it("is idempotent, also for a revoked session", async () => {
    const first = await createOk();
    await createOk(); // revokes the first
    expect((await end(first.session_id)).status).toBe(204);
    expect((await end(first.session_id)).status).toBe(204);
  });

  it("another user's session gets the same 404 as a missing or malformed one", async () => {
    const { session_id } = await createOk();
    for (const res of [await end(session_id, 2), await end("00000000000000ff"), await end("not-a-wire-id"), await end("0000000000000000")]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Session not found" });
    }
    expect(sessions.get(session_id)!.ended_at).toBeNull();
  });

  it("needs a signed-in user", async () => {
    const { session_id } = await createOk();
    expect((await end(session_id, null)).status).toBe(401);
    expect(sessions.get(session_id)!.ended_at).toBeNull();
  });
});

describe("LIVE_MIN_APP_VERSION (SWIRL-149)", () => {
  let env: Record<string, unknown>;
  beforeAll(async () => {
    ({ env } = (await import("@/env")) as unknown as { env: Record<string, unknown> });
  });
  afterEach(() => {
    delete env.LIVE_MIN_APP_VERSION;
  });

  it("an app below the minimum gets 426 please-update before its key is looked up", async () => {
    const { APP_UPDATE_MESSAGE } = await import("@/modules/live-sessions/client-version");
    env.LIVE_MIN_APP_VERSION = "0.2.0";
    for (const ua of [undefined, "streamwizard-live-android/0.1.0"]) {
      const res = await create({ stream_key_id: KEY_A1 }, { ua });
      expect(res.status).toBe(426);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: "Update required", message: APP_UPDATE_MESSAGE, min_version: "0.2.0" });
    }
    expect(ownerLookups).toBe(0);
    expect(sessions.size).toBe(0);
    expect((await create({ stream_key_id: KEY_A1 }, { ua: "streamwizard-live-android/0.2.0" })).status).toBe(201);
  });

  it("never cuts a running stream: renew and end of an older app's session still work", async () => {
    const { session_id } = await createOk();
    env.LIVE_MIN_APP_VERSION = "9.0.0";
    expect((await renew(session_id)).status).toBe(200);
    expect((await end(session_id)).status).toBe(204);
  });
});

describe("secrets stay out of logs and errors", () => {
  it("no session secret or stream key in console output or error responses", async () => {
    const streamKeys = [...keys.values()].map((k) => k.stream_key);
    const created = await createOk(KEY_A1);
    await lookup(created.session_id);

    // Failure paths that log: a database error on create, an undecryptable
    // secret on lookup, a rejected sign-in.
    createError = "XX000";
    const failed = await create({ stream_key_id: KEY_A2 });
    createError = null;
    const second = await createOk(KEY_A2);
    sessions.get(second.session_id)!.secret_tag = Buffer.alloc(16).toString("base64");
    const broken = await lookup(second.session_id);
    expect(broken.status).toBe(500);
    await create({ stream_key_id: KEY_A1 }, { user: null });
    const renewed = await renew(created.session_id);
    renewError = "XX000";
    const failedRenew = await renew(created.session_id);
    renewError = null;

    const output =
      logged.join("\n") + (await failed.text()) + (await broken.text()) + (await renewed.text()) + (await failedRenew.text());
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of [created.session_secret, second.session_secret, ...streamKeys]) {
      expect(output).not.toContain(secret);
    }
  });
});
