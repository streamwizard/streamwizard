import { beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAnsweringClient } from "../../lib/test-client";
import type { Database } from "../../types/supabase";

// Dummy key for the output-key and passphrase tests, set before the crypto module first reads it.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const { encryptToken } = await import("../../crypto");
const { getOutputKeysForKey, getStreamKeyOwner, hashStreamKey, setIngestKeysActiveForUser } = await import("./ingest");
const { endOpenIngestSessionsForNode, getValidIngestSession } = await import("./node-sessions");

/**
 * An ingest key only opens a session while its owner holds a plan that counts,
 * and a plan change turns a user's keys off or on without deleting them.
 */

type Row = Record<string, unknown>;

/** Reads a column, following one level of embedding ("plans.product_id"). */
function valueOf(row: Row, column: string): unknown {
  const [head, tail] = column.split(".", 2);
  if (head === undefined || tail === undefined) return row[column];
  const embedded = row[head] as Row | Row[] | null;
  return Array.isArray(embedded) ? embedded[0]?.[tail] : embedded?.[tail];
}

/** One `col.op.value` term of a PostgREST or() filter (is.null and gt only). */
function orTermMatches(row: Row, term: string): boolean {
  const [column, op, ...rest] = term.split(".");
  const value = rest.join(".");
  if (column === undefined) throw new Error(`unsupported or() term ${term}`);
  const actual = valueOf(row, column);
  if (op === "is" && value === "null") return actual === null;
  if (op === "gt") return typeof actual === "string" && new Date(actual) > new Date(value);
  throw new Error(`unsupported or() term ${term}`);
}

/** In-memory PostgREST stand-in that applies the filters the query modules use. */
function fakeClient(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      let update: Row | null = null;
      let limit = Number.POSITIVE_INFINITY;
      const matching = () => (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
      const run = () => {
        const rows = matching().slice(0, limit);
        if (update) for (const row of rows) Object.assign(row, update);
        return rows;
      };
      const chain = {
        select: () => chain,
        update: (values: Row) => {
          update = values;
          return chain;
        },
        eq: (column: string, value: unknown) => {
          filters.push((row) => valueOf(row, column) === value);
          return chain;
        },
        in: (column: string, values: readonly unknown[]) => {
          filters.push((row) => values.includes(valueOf(row, column)));
          return chain;
        },
        is: (column: string, value: null) => {
          filters.push((row) => valueOf(row, column) === value);
          return chain;
        },
        gt: (column: string, value: string) => {
          filters.push((row) => new Date(valueOf(row, column) as string) > new Date(value));
          return chain;
        },
        lt: (column: string, value: string) => {
          filters.push((row) => new Date(valueOf(row, column) as string) < new Date(value));
          return chain;
        },
        or: (expr: string) => {
          filters.push((row) => expr.split(",").some((term) => orTermMatches(row, term)));
          return chain;
        },
        order: () => chain,
        limit: (n: number) => {
          limit = n;
          return chain;
        },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (resolve: (value: { data: Row[]; error: null }) => unknown) => resolve({ data: run(), error: null }),
      };
      return chain;
    },
  } as unknown as SupabaseClient<Database>;
}

/** fakeClient, but every query on `table` fails the way PostgREST reports it. */
function failingOn(table: string, tables: Record<string, Row[]>) {
  const client = fakeClient(tables);
  return {
    from(name: string) {
      const chain = client.from(name as never) as unknown as Record<string, unknown>;
      if (name !== table) return chain;
      const failed = { data: null, error: { message: "connection refused" } };
      chain.maybeSingle = async () => failed;
      chain.then = (resolve: (value: typeof failed) => unknown) => resolve(failed);
      return chain;
    },
  } as unknown as SupabaseClient<Database>;
}

/** The stored columns of an SRT passphrase. */
function storedPassphrase(passphrase: string) {
  const { ciphertext, iv, authTag } = encryptToken(passphrase);
  return { srt_passphrase_ciphertext: ciphertext, srt_passphrase_iv: iv, srt_passphrase_tag: authTag };
}
const UNREADABLE = { ...storedPassphrase("a-made-up-passphrase"), srt_passphrase_tag: randomBytes(16).toString("base64") };

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

function subscription(overrides: Row = {}): Row {
  return {
    id: "sub-1",
    user_id: "u1",
    status: "active",
    current_period_end: null,
    created_at: inDays(-30),
    plans: { product_id: "cloud_obs" },
    ...overrides,
  };
}

let keys: Row[];

beforeEach(() => {
  keys = [
    {
      id: "key-1",
      user_id: "u1",
      label: "Camera 1",
      stream_key_hash: hashStreamKey("sk-live"),
      stream_key_prefix: "sk-live",
      is_active: true,
    },
  ];
});

describe("hashStreamKey", () => {
  test("is the hex SHA-256 the migration's trigger writes", () => {
    // encode(sha256(convert_to('sk-live', 'UTF8')), 'hex')
    expect(hashStreamKey("sk-live")).toBe("3f3086c6cd3b0ae39a9cc74603ed08e144b4dfc77499fc91e17fb054f7723455");
  });
});

describe("getStreamKeyOwner", () => {
  test('a failed query throws instead of answering "no such key"', async () => {
    const tables = { ingest_stream_keys: keys, user_subscriptions: [subscription()] };
    for (const table of ["ingest_stream_keys", "user_subscriptions"]) {
      await expect(getStreamKeyOwner(failingOn(table, tables), "sk-live", "cloud_obs")).rejects.toMatchObject({
        message: "connection refused",
      });
    }
  });

  test("an active key whose owner has an active plan opens", async () => {
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription()] });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toEqual({
      user_id: "u1",
      key_id: "key-1",
      label: "Camera 1",
      key_prefix: "sk-live",
      srt_passphrase: null,
    });
  });

  test("a key's SRT passphrase comes along decrypted", async () => {
    Object.assign(keys[0]!, storedPassphrase("a-made-up-passphrase"));
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription()] });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toMatchObject({ srt_passphrase: "a-made-up-passphrase" });
  });

  test("a passphrase that can't be decrypted throws instead of answering that there is none", async () => {
    Object.assign(keys[0]!, UNREADABLE);
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription()] });
    await expect(getStreamKeyOwner(client, "sk-live", "cloud_obs")).rejects.toThrow();
  });

  test("a key still opens on a database without the passphrase columns", async () => {
    const { client, requests } = createAnsweringClient([
      { error: { code: "42703" } },
      { data: [{ id: "key-1", user_id: "u1", label: "Camera 1", stream_key_prefix: "sk-live" }] },
      { data: [{ user_id: "u1" }] },
    ]);
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toMatchObject({ key_id: "key-1", srt_passphrase: null });
    for (const request of requests.slice(0, 2)) {
      expect(request.params).toMatchObject({ stream_key_hash: `eq.${hashStreamKey("sk-live")}`, is_active: "eq.true" });
    }
  });

  test("a trialing plan with a period still running opens", async () => {
    const client = fakeClient({
      ingest_stream_keys: keys,
      user_subscriptions: [subscription({ status: "trialing", current_period_end: inDays(3) })],
    });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).not.toBeNull();
  });

  test("an owner with no plan is refused", async () => {
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [] });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toBeNull();
  });

  test("a plan whose period has ended is refused, even while its status is still active", async () => {
    const client = fakeClient({
      ingest_stream_keys: keys,
      user_subscriptions: [subscription({ current_period_end: inDays(-1) })],
    });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toBeNull();
  });

  test("a canceled plan is refused, a past_due one is left to the caller", async () => {
    const owner = (status: string) =>
      getStreamKeyOwner(fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription({ status })] }), "sk-live", "cloud_obs");
    expect(await owner("canceled")).toBeNull();
    expect(await owner("past_due")).not.toBeNull();
  });

  test("a plan for another product is refused", async () => {
    const client = fakeClient({
      ingest_stream_keys: keys,
      user_subscriptions: [subscription({ plans: { product_id: "ingest_server" } })],
    });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toBeNull();
  });

  test("another user's plan doesn't count", async () => {
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription({ user_id: "u2" })] });
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toBeNull();
  });

  test("an inactive or unknown key is refused", async () => {
    const client = fakeClient({ ingest_stream_keys: keys, user_subscriptions: [subscription()] });
    keys[0]!.is_active = false;
    expect(await getStreamKeyOwner(client, "sk-live", "cloud_obs")).toBeNull();
    expect(await getStreamKeyOwner(client, "sk-other", "cloud_obs")).toBeNull();
  });
});

describe("setIngestKeysActiveForUser", () => {
  beforeEach(() => {
    keys = [
      { id: "key-1", user_id: "u1", is_active: true },
      { id: "key-2", user_id: "u1", is_active: false },
      { id: "key-3", user_id: "u2", is_active: true },
    ];
  });

  test("turns only that user's active keys off and keeps the rows", async () => {
    const client = fakeClient({ ingest_stream_keys: keys });
    expect(await setIngestKeysActiveForUser(client, "u1", false)).toEqual(["key-1"]);
    expect(keys.map((k) => [k.id, k.is_active])).toEqual([
      ["key-1", false],
      ["key-2", false],
      ["key-3", true],
    ]);
  });

  test("turns that user's keys back on", async () => {
    const client = fakeClient({ ingest_stream_keys: keys });
    expect(await setIngestKeysActiveForUser(client, "u1", true)).toEqual(["key-2"]);
    expect(keys.filter((k) => k.user_id === "u1").every((k) => k.is_active)).toBe(true);
  });

  test("throws on a database error", async () => {
    const failing = {
      from: () => {
        const chain = {
          update: () => chain,
          eq: () => chain,
          select: async () => ({ data: null, error: new Error("db down") }),
        };
        return chain;
      },
    } as unknown as SupabaseClient<Database>;
    await expect(setIngestKeysActiveForUser(failing, "u1", false)).rejects.toThrow("db down");
  });
});

describe("getOutputKeysForKey", () => {
  test("decrypts encrypted keys and still reads rows the re-encrypt script hasn't reached", async () => {
    const enc = encryptToken("out-encrypted");
    const client = fakeClient({
      ingest_output_keys: [
        { key_id: "key-1", is_active: true, output_key: null, output_key_ciphertext: enc.ciphertext, output_key_iv: enc.iv, output_key_tag: enc.authTag },
        { key_id: "key-1", is_active: true, output_key: "out-plain", output_key_ciphertext: null, output_key_iv: null, output_key_tag: null },
        { key_id: "key-1", is_active: false, output_key: "out-off" },
        { key_id: "key-2", is_active: true, output_key: "out-other" },
      ],
    });
    expect(await getOutputKeysForKey(client, "key-1")).toEqual({
      data: [{ output_key: "out-encrypted" }, { output_key: "out-plain" }],
      error: null,
    });
  });
});

describe("getValidIngestSession", () => {
  /** A running session on node-1 opened with the current key of an owner with a plan. */
  function tables(session: Row = {}, key: Row = {}, subscriptions: Row[] = [subscription()]) {
    return {
      ingest_sessions: [
        {
          id: "session-1",
          user_id: "u1",
          key_id: "key-1",
          node_id: "node-1",
          protocol: "srt",
          ended_at: null,
          stream_key_prefix: "aaaaaaaa",
          live_session_id: null,
          ingest_stream_keys: { is_active: true, stream_key_prefix: "aaaaaaaa", ...key },
          ...session,
        },
      ],
      user_subscriptions: subscriptions,
    };
  }
  const check = (rows: Record<string, Row[]>, sessionId = "session-1", nodeId = "node-1") =>
    getValidIngestSession(fakeClient(rows), sessionId, nodeId, "cloud_obs");

  test("an open session on the current key is valid", async () => {
    expect(await check(tables())).toEqual({ user_id: "u1", key_id: "key-1", srt_passphrase: null });
  });

  test("the key's current SRT passphrase comes along decrypted; one that can't be decrypted throws", async () => {
    expect(await check(tables({}, storedPassphrase("a-made-up-passphrase")))).toMatchObject({
      srt_passphrase: "a-made-up-passphrase",
    });
    await expect(check(tables({}, UNREADABLE))).rejects.toThrow();
  });

  test("a session stays valid on a database without the passphrase columns", async () => {
    const session = { user_id: "u1", key_id: "key-1", protocol: "srt", stream_key_prefix: "aaaaaaaa" };
    const { client, requests } = createAnsweringClient([
      { error: { code: "42703" } },
      { data: [{ ...session, ingest_stream_keys: { is_active: true, stream_key_prefix: "aaaaaaaa" } }] },
      { data: [{ user_id: "u1" }] },
    ]);
    expect(await getValidIngestSession(client, "session-1", "node-1", "cloud_obs")).toEqual({
      user_id: "u1",
      key_id: "key-1",
      srt_passphrase: null,
    });
    for (const request of requests.slice(0, 2)) {
      expect(request.params).toMatchObject({ id: "eq.session-1", node_id: "eq.node-1", ended_at: "is.null" });
    }
  });

  test("a key rotated since the session opened ends its validity", async () => {
    expect(await check(tables({}, { stream_key_prefix: "bbbbbbbb" }))).toBeNull();
  });

  test("a session opened before the prefix was stored stays valid", async () => {
    expect(await check(tables({ stream_key_prefix: null }))).not.toBeNull();
  });

  test("a deactivated key is not valid, also for a session without a stored prefix", async () => {
    expect(await check(tables({}, { is_active: false }))).toBeNull();
    expect(await check(tables({ stream_key_prefix: null }, { is_active: false }))).toBeNull();
  });

  test("an ended session is not valid", async () => {
    expect(await check(tables({ ended_at: inDays(-1) }))).toBeNull();
  });

  test("a missing session (its key was deleted) and another node's are not valid", async () => {
    expect(await check(tables(), "session-2")).toBeNull();
    expect(await check(tables(), "session-1", "node-2")).toBeNull();
  });

  test("an owner whose plan ended is not valid", async () => {
    expect(await check(tables({}, {}, []))).toBeNull();
    expect(await check(tables({}, {}, [subscription({ status: "canceled" })]))).toBeNull();
    expect(await check(tables({}, {}, [subscription({ status: "past_due", current_period_end: inDays(-1) })]))).toBeNull();
  });

  test("one failed payment (past_due) leaves it valid", async () => {
    expect(await check(tables({}, {}, [subscription({ status: "past_due", current_period_end: inDays(20) })]))).not.toBeNull();
  });

  /** `tables()` for a phone's session, on a live session. */
  const phone = (live: Row = {}, session: Row = {}, key: Row = {}) => ({
    ...tables({ protocol: "swl", live_session_id: "live-1", ...session }, key),
    live_sessions: [{ id: "live-1", ended_at: null, revoked_at: null, expires_at: inDays(1), ...live }],
  });

  test("a phone's session is valid only while its live session is open", async () => {
    expect(await check(phone())).not.toBeNull();
    for (const over of [{ revoked_at: inDays(-1) }, { ended_at: inDays(-1) }, { expires_at: inDays(-1) }]) {
      expect(await check(phone(over))).toBeNull();
    }
  });

  test("a phone's session is over once its live session was cleaned up", async () => {
    expect(await check(phone({}, { live_session_id: null }))).toBeNull();
  });

  test("a phone's session gets no SRT passphrase, and doesn't need a readable one", async () => {
    for (const stored of [storedPassphrase("a-made-up-passphrase"), UNREADABLE]) {
      expect(await check(phone({}, {}, stored))).toEqual({ user_id: "u1", key_id: "key-1", srt_passphrase: null });
    }
  });

  test("a failed query throws instead of answering that the session is not valid", async () => {
    for (const table of ["ingest_sessions", "live_sessions", "user_subscriptions"]) {
      await expect(
        getValidIngestSession(failingOn(table, phone()), "session-1", "node-1", "cloud_obs"),
      ).rejects.toMatchObject({ message: "connection refused" });
    }
  });
});

describe("endOpenIngestSessionsForNode", () => {
  const ASKED = new Date("2026-11-02T12:00:00.000Z");
  const before = { started_at: "2026-11-02T09:00:00.000Z", ended_at: null as string | null };
  const sessions = () => [
    { ...before, id: "open-1", user_id: "u1", node_id: "node-1" },
    { ...before, id: "open-2", user_id: "u2", node_id: "node-1" },
    { ...before, id: "ended", user_id: "u1", node_id: "node-1", ended_at: "2026-11-02T10:00:00.000Z" },
    { ...before, id: "other-node", user_id: "u1", node_id: "node-2" },
    { ...before, id: "came-in-since", user_id: "u1", node_id: "node-1", started_at: "2026-11-02T12:00:01.000Z" },
  ];

  test("ends that node's open sessions from before it asked and leaves the rest alone", async () => {
    const rows = sessions();
    const ended = await endOpenIngestSessionsForNode(fakeClient({ ingest_sessions: rows }), "node-1", ASKED);
    expect(ended.map((s) => [s.id, s.user_id])).toEqual([
      ["open-1", "u1"],
      ["open-2", "u2"],
    ]);
    expect(rows.slice(0, 2).every((row) => row.ended_at !== null)).toBe(true);
    expect(rows.slice(2).map((row) => row.ended_at)).toEqual(["2026-11-02T10:00:00.000Z", null, null]);
  });

  test("throws on a database error", async () => {
    await expect(
      endOpenIngestSessionsForNode(failingOn("ingest_sessions", { ingest_sessions: sessions() }), "node-1", ASKED),
    ).rejects.toMatchObject({ message: "connection refused" });
  });
});
