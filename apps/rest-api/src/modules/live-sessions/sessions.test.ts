import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { decryptToken } from "@repo/supabase/crypto";
import {
  type Answer,
  answerOf,
  call,
  create,
  type Created,
  created,
  db,
  end,
  ENDPOINTS,
  env,
  failPayment,
  failures,
  KEY_A1,
  KEY_A2,
  KEY_B1,
  KEY_OFF,
  queriesOf,
  renew,
  reports,
  resetLive,
  unknownKey,
  USER_A,
} from "./live.fixture";

// What the phone gets for a session: opening, renewing and ending one, and the
// keys it can pick. Where it streams to is in sessions.target.test.ts, the
// limits in sessions.limits.test.ts.

const NOW = Date.parse("2026-11-20T11:00:00Z");
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => setSystemTime(new Date(NOW + ms));

beforeEach(() => {
  resetLive();
  at(0);
});
afterEach(() => void setSystemTime());

const INVALID_KEY: Answer = [403, { error: "Invalid stream key", code: "invalid_key" }];
const NOT_FOUND: Answer = [404, { error: "Session not found" }];

describe("POST /api/live/sessions", () => {
  test("answers with everything the phone needs to stream", async () => {
    const res = await create({ stream_key_id: KEY_A1 }, { ip: "203.0.113.7" });
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const session = (await res.json()) as Created;
    expect(session).toEqual({
      session_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      session_secret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      protocol_version: 1,
      stream_key_id: KEY_A1,
      ingest: ENDPOINTS,
      region: null,
      expires_at: "2026-11-21T11:00:00.000Z",
      expires_in: 86_400,
      latency_ms: 2000,
    });

    const { secret_ciphertext, secret_iv, secret_tag, ...row } = db.sessions.get(session.session_id)!;
    expect(row).toMatchObject({
      user_id: USER_A,
      key_id: KEY_A1,
      stream_key_hash: `hash-of-${KEY_A1}`,
      protocol_version: 1,
      created_ip: "203.0.113.7",
      latency_ms: 2000,
      latency_max_ms: null,
      node_id: null,
    });
    // The secret is stored, but only encrypted.
    expect(decryptToken(secret_ciphertext, secret_iv, secret_tag)).toBe(session.session_secret);
    expect(JSON.stringify([...db.sessions.values()])).not.toContain(session.session_secret);
  });

  test("lasts LIVE_SESSION_LIFETIME_S", async () => {
    env.LIVE_SESSION_LIFETIME_S = 600;
    expect(await created()).toMatchObject({ expires_at: "2026-11-20T11:10:00.000Z", expires_in: 600 });
  });

  test("every session has an id and a secret of its own", async () => {
    const [first, second] = [await created(), await created({ stream_key_id: KEY_A2 })];
    expect(first.session_id).not.toBe(second.session_id);
    expect(first.session_secret).not.toBe(second.session_secret);
  });

  test("an address that isn't one is stored as none", async () => {
    const { session_id } = await created(undefined, { ip: "unknown" });
    expect(db.sessions.get(session_id)!.created_ip).toBeNull();
  });

  test("tries again with another id when one is taken, three times in all", async () => {
    db.takenWireIds = 2;
    await created();
    expect(queriesOf("createLiveSession")).toBe(3);
    db.takenWireIds = 3;
    expect((await create()).status).toBe(500);
    expect(queriesOf("createLiveSession")).toBe(6);
  });

  test("needs a signed-in user", async () => {
    expect((await create(undefined, { user: null })).status).toBe(401);
    expect(db.queries).toEqual([]);
  });

  test.each([
    [null],
    ["{not json"],
    [{ stream_key_id: "" }],
    [{ stream_key_id: "sk-a-raw-key" }],
    [{ stream_key_id: 42 }],
    [{ region: "EU West" }],
  ])("refuses the body %p before it reads anything", async (body) => {
    expect(await answerOf(await create(body))).toEqual([400, { error: "Invalid body" }]);
    expect(db.queries).toEqual([]);
  });

  test.each(["listLiveIngestNodes", "listActiveIngestKeysForUser", "usersWithActiveSubscription", "createLiveSession"])(
    "a database that fails at %s is a 500 the phone tries again, not a refusal",
    async (query) => {
      db.failing.add(query);
      expect(await answerOf(await create())).toEqual([500, { error: "Could not start the session" }]);
      expect(db.sessions.size).toBe(0);
    },
  );
});

describe("the delay of a new session", () => {
  const delays = async (body: object) => {
    const session = await created({ stream_key_id: KEY_A1, ...body });
    const { latency_ms, latency_max_ms } = db.sessions.get(session.session_id)!;
    // The phone hears what is stored, which is what the ingest node gets.
    expect(session.latency_ms).toBe(latency_ms);
    expect(session.latency_max_ms ?? null).toBe(latency_max_ms);
    expect("latency_max_ms" in session).toBe(latency_max_ms !== null);
    return [latency_ms, latency_max_ms];
  };

  test("LIVE_LATENCY_MS when the phone asks for none", async () => {
    env.LIVE_LATENCY_MS = 4000;
    expect(await delays({})).toEqual([4000, null]);
  });

  test("what the phone asks for, up to LIVE_MAX_LATENCY_MS", async () => {
    expect(await delays({ latency_ms: 800 })).toEqual([800, null]);
    expect(await delays({ latency_ms: 8000 })).toEqual([5000, null]);
    env.LIVE_MAX_LATENCY_MS = 10_000;
    expect(await delays({ latency_ms: 10_000 })).toEqual([10_000, null]);
  });

  test("may grow by itself up to what the phone allows and LIVE_MAX_LATENCY_MS", async () => {
    expect(await delays({ latency_max_ms: 4000 })).toEqual([2000, 4000]);
    expect(await delays({ latency_ms: 2000, latency_max_ms: 10_000 })).toEqual([2000, 5000]);
    env.LIVE_MAX_LATENCY_MS = 10_000;
    expect(await delays({ latency_ms: 2000, latency_max_ms: 10_000 })).toEqual([2000, 10_000]);
  });

  test("doesn't grow when that leaves no room above the delay itself", async () => {
    expect(await delays({ latency_ms: 8000, latency_max_ms: 10_000 })).toEqual([5000, null]);
    expect(await delays({ latency_ms: 5000, latency_max_ms: 9000 })).toEqual([5000, null]);
    expect(await delays({ latency_ms: 3000, latency_max_ms: 3000 })).toEqual([3000, null]);
  });

  const LATENCY = "latency_ms must be a whole number of milliseconds, 800-10000";
  const LATENCY_MAX = "latency_max_ms must be a whole number of milliseconds, 800-10000, and not below latency_ms";
  test.each([
    ...[799, 10_001, 2000.5, "2000", null, 0, -1].map((latency_ms) => [{ latency_ms }, LATENCY] as const),
    [{ latency_ms: 10_001, latency_max_ms: 799 }, LATENCY] as const,
    ...[799, 10_001, 5000.5, "5000", null].map((latency_max_ms) => [{ latency_max_ms }, LATENCY_MAX] as const),
    [{ latency_ms: 3000, latency_max_ms: 2999 }, LATENCY_MAX] as const,
  ])("%p is a 400 that says what is wrong", async (body, error) => {
    expect(await answerOf(await create({ stream_key_id: KEY_A1, ...body }))).toEqual([400, { error }]);
    expect(db.sessions.size).toBe(0);
  });
});

describe("the key of a new session", () => {
  const remove = (...ids: string[]) => ids.forEach((id) => db.keys.delete(id));

  test("the one the phone names, when it is the account's own", async () => {
    const { session_id, stream_key_id } = await created({ stream_key_id: KEY_A2 });
    expect(stream_key_id).toBe(KEY_A2);
    expect(db.sessions.get(session_id)).toMatchObject({ key_id: KEY_A2, stream_key_hash: `hash-of-${KEY_A2}` });
  });

  test("the only active one, when the phone names none", async () => {
    remove(KEY_A2);
    const { session_id, stream_key_id } = await created({});
    expect(stream_key_id).toBe(KEY_A1);
    expect(db.sessions.get(session_id)!.key_id).toBe(KEY_A1);
  });

  test("without one the phone hears that there is none, or that it has to pick", async () => {
    const pick: Answer = [422, { error: "Pick an ingest key", code: "key_required" }];
    expect(await answerOf(await create({}))).toEqual(pick);
    // The value of a key is never read, not even to match one.
    expect(await answerOf(await create({ stream_key: "sk-a-raw-key" }))).toEqual(pick);
    remove(KEY_A1, KEY_A2);
    expect(await answerOf(await create({}))).toEqual([422, { error: "No ingest key on this account", code: "no_key" }]);
    expect(db.sessions.size).toBe(0);
  });

  test("one answer for a key that is unknown, off or someone else's", async () => {
    for (const stream_key_id of [unknownKey(1), KEY_OFF, KEY_B1]) {
      expect(await answerOf(await create({ stream_key_id }))).toEqual(INVALID_KEY);
    }
    expect(db.sessions.size).toBe(0);
  });

  test.each([
    ["without a plan", () => db.withPlan.delete(USER_A)],
    ["that is banned", () => db.banned.add(USER_A)],
    ["that is being deleted", () => db.withoutProfile.add(USER_A)],
  ])("and the same for an account %s, whatever keys it has", async (_who, change) => {
    change();
    expect(await answerOf(await create({ stream_key_id: KEY_A1 }))).toEqual(INVALID_KEY);
    for (const id of [KEY_A2, KEY_A1]) {
      expect(await answerOf(await create({}))).toEqual(INVALID_KEY);
      remove(id);
    }
    expect(await answerOf(await create({}))).toEqual(INVALID_KEY);
    expect(db.sessions.size).toBe(0);
    expect((await create({ stream_key_id: KEY_B1 }, { user: 2 })).status).toBe(201);
  });

  test("after a failed payment only while a stream is running", async () => {
    failPayment(USER_A);
    expect(await answerOf(await create())).toEqual(INVALID_KEY);
    db.streaming.add(USER_A);
    expect((await create()).status).toBe(201);
  });

  test.each([
    ["gets another value", () => (db.keys.get(KEY_A1)!.hash = "hash-of-the-new-value")],
    ["is turned off", () => (db.keys.get(KEY_A1)!.is_active = false)],
  ])("no session when the key %s while it is being opened", async (_what, change) => {
    db.afterKeyRead = change;
    expect(await answerOf(await create())).toEqual(INVALID_KEY);
    expect(db.sessions.size).toBe(0);
  });
});

describe("two phones on one key", () => {
  const A = "aaaaaaaa-0000-4000-8000-000000000001";
  const B = "bbbbbbbb-0000-4000-8000-000000000001";
  const live = (stream_id: string) => create({ stream_key_id: KEY_A1, stream_id });
  const recover = (stream_id: string) => create({ stream_key_id: KEY_A1, stream_id, recovering: true });
  const elsewhere: Answer = [409, { error: "Another phone is live with this stream key", code: "live_elsewhere" }];

  test("the phone that lost the stream hears so, and the other one keeps its session", async () => {
    await live(A);
    const { session_id } = (await (await live(B)).json()) as Created;
    expect(await answerOf(await recover(A))).toEqual(elsewhere);
    expect((await renew(session_id)).status).toBe(200);
    expect(failures.map(({ action, reason }) => [action, reason])).toEqual([["create", "live_elsewhere"]]);
    expect(reports).toEqual([]);
  });

  test("a person takes the stream back, and then the other phone hears it", async () => {
    await live(A);
    await live(B);
    expect((await live(A)).status).toBe(201);
    expect(await answerOf(await recover(B))).toEqual(elsewhere);
  });

  test("a phone that only lost its connection recovers, also when the answer before was lost", async () => {
    await live(A);
    expect((await recover(A)).status).toBe(201);
    expect((await recover(A)).status).toBe(201);
  });

  test("recovery goes on when the other stream has ended", async () => {
    await live(A);
    const { session_id } = (await (await live(B)).json()) as Created;
    await end(session_id);
    expect((await recover(A)).status).toBe(201);
  });

  test("an app that recovers says which stream, and an older app sends neither", async () => {
    expect(await answerOf(await create({ stream_key_id: KEY_A1, recovering: true }))).toEqual([400, { error: "Invalid body" }]);
    expect((await create({ stream_key_id: KEY_A1, stream_id: "phone-a" })).status).toBe(400);
    expect((await create({ stream_key_id: KEY_A1 })).status).toBe(201);
    expect(await answerOf(await recover(A))).toEqual(elsewhere);
  });
});

describe("LIVE_MIN_APP_VERSION", () => {
  const app = (version: string) => ({ userAgent: `streamwizard-live-android/${version}` });

  test("an app below it is asked to update, before anything is read", async () => {
    env.LIVE_MIN_APP_VERSION = "0.2.0";
    for (const options of [{}, app("0.1.9")]) {
      expect(await answerOf(await create(undefined, options))).toEqual([
        426,
        { error: "Update required", message: expect.stringContaining("Update it"), min_version: "0.2.0" },
      ]);
    }
    expect(db.queries).toEqual([]);
    expect((await create(undefined, app("0.2.0"))).status).toBe(201);
  });

  test("doesn't stop a stream that runs: an older app can still renew and end", async () => {
    const { session_id } = await created();
    env.LIVE_MIN_APP_VERSION = "9.0.0";
    expect((await renew(session_id)).status).toBe(200);
    expect((await end(session_id)).status).toBe(204);
  });
});

describe("POST /api/live/sessions/:session_id/renew", () => {
  test("the same session, for one lifetime from now", async () => {
    const { session_id } = await created();
    at(20 * HOUR);
    const res = await renew(session_id);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const renewed = { session_id, expires_at: "2026-11-22T07:00:00.000Z", expires_in: 86_400 };
    expect(await answerOf(res)).toEqual([200, renewed]);
    // Again right away: not a second lifetime on top.
    expect(await answerOf(await renew(session_id))).toEqual([200, renewed]);

    env.LIVE_SESSION_LIFETIME_S = 3600;
    const shorter = { session_id, expires_at: "2026-11-21T08:00:00.000Z", expires_in: 3600 };
    expect(await answerOf(await renew(session_id))).toEqual([200, shorter]);
  });

  test("one 404 for every session that can't be renewed", async () => {
    const own = (await created()).session_id;
    const other = (await created({ stream_key_id: KEY_B1 }, { user: 2 })).session_id;
    const ended = (await created({ stream_key_id: KEY_A2 })).session_id;
    await end(ended);
    const keyOff = (await created({ stream_key_id: KEY_A2 })).session_id;
    db.keys.get(KEY_A2)!.is_active = false;
    const before = structuredClone(db.sessions);

    const malformed = ["not-a-wire-id", "0000000000000000", "9F3C2A71E04B5D18"];
    for (const id of [...malformed, "00000000000000ff", other, ended, keyOff]) {
      expect(await answerOf(await renew(id))).toEqual(NOT_FOUND);
    }
    at(24 * HOUR);
    expect(await answerOf(await renew(own))).toEqual(NOT_FOUND);
    expect(db.sessions).toEqual(before);
  });

  test.each([
    ["lost its plan", () => db.withPlan.delete(USER_A)],
    ["was banned", () => db.banned.add(USER_A)],
    ["is being deleted", () => db.withoutProfile.add(USER_A)],
  ])("a 404 for an account that %s", async (_what, change) => {
    const { session_id } = await created();
    change();
    expect(await answerOf(await renew(session_id))).toEqual(NOT_FOUND);
    expect(queriesOf("renewLiveSessionForUser")).toBe(0);
  });

  test("needs a signed-in user", async () => {
    const { session_id } = await created();
    expect((await renew(session_id, null)).status).toBe(401);
    expect(queriesOf("renewLiveSessionForUser")).toBe(0);
  });

  test("a failed payment doesn't stop the renewal of a stream that is running, only of an unused session", async () => {
    const { session_id } = await created();
    failPayment(USER_A);
    expect(await answerOf(await renew(session_id))).toEqual(NOT_FOUND);
    db.streaming.add(USER_A);
    expect((await renew(session_id)).status).toBe(200);
  });

  test.each(["usersWithActiveSubscription", "listBannedUserIds", "renewLiveSessionForUser"])(
    "a database that fails at %s is a 500, never the 404 that ends the stream",
    async (query) => {
      const { session_id } = await created();
      db.failing.add(query);
      expect(await answerOf(await renew(session_id))).toEqual([500, { error: "Could not renew the session" }]);
    },
  );
});

describe("POST /api/live/sessions/:session_id/end", () => {
  test("ends the user's session, and says so again when it had ended", async () => {
    const { session_id } = await created();
    for (let i = 0; i < 2; i++) expect((await end(session_id)).status).toBe(204);
    expect(db.sessions.get(session_id)!.ended_at).not.toBeNull();
  });

  test("one 404 for a session that is someone else's, unknown or malformed", async () => {
    const { session_id } = await created();
    expect(await answerOf(await end(session_id, 2))).toEqual(NOT_FOUND);
    for (const id of ["00000000000000ff", "not-a-wire-id", "0000000000000000"]) {
      expect(await answerOf(await end(id))).toEqual(NOT_FOUND);
    }
    expect(db.sessions.get(session_id)!.ended_at).toBeNull();
  });

  test("needs a signed-in user", async () => {
    const { session_id } = await created();
    expect((await end(session_id, null)).status).toBe(401);
    expect(db.sessions.get(session_id)!.ended_at).toBeNull();
  });

  test("a database that fails is a 500, so the phone tries again", async () => {
    const { session_id } = await created();
    db.failing.add("endLiveSessionForUser");
    expect(await answerOf(await end(session_id))).toEqual([500, { error: "Could not end the session" }]);
    expect(reports.map(({ action }) => action)).toContain("live-sessions.end");
  });
});

describe("GET /api/live/keys", () => {
  test("the user's active keys by id and name, nothing else about them", async () => {
    const res = await call("GET", "/keys");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const keys = [
      { id: KEY_A1, label: "Key a1" },
      { id: KEY_A2, label: "Key a2" },
    ];
    expect(await answerOf(res)).toEqual([200, { keys }]);
    expect(await answerOf(await call("GET", "/keys", { user: 3 }))).toEqual([200, { keys: [] }]);
  });

  test("needs a signed-in user", async () => {
    expect((await call("GET", "/keys", { user: null })).status).toBe(401);
    expect(db.queries).toEqual([]);
  });

  test("a database that fails is a 500, not an empty list", async () => {
    db.failing.add("listActiveIngestKeysForUser");
    expect(await answerOf(await call("GET", "/keys"))).toEqual([500, { error: "Could not list the keys" }]);
  });
});
