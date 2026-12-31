import { beforeEach, describe, expect, test } from "bun:test";
import { createServerTestClient } from "../../lib/server-test-client";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { getLiveBroadcasters, getLiveStream, getLiveStreamOfUser, markBroadcasterOffline } from "./live-status";

// The fake keeps one broadcaster_live_status table in memory and applies the
// filters the query sends, so these tests check when the row is left alone.

type Row = {
  broadcaster_id: string;
  stream_id: string | null;
  is_live: boolean;
  stream_started_at: string | null;
  stream_ended_at: string | null;
};

let row: Row;
let failUpdate: boolean;
let failRead: boolean;

const client = {
  from(table: string) {
    expect(table).toBe("broadcaster_live_status");
    return {
      select() {
        const filters: ((candidate: Row) => boolean)[] = [];
        const chain = {
          eq(column: keyof Row, value: string | boolean) {
            filters.push((candidate) => candidate[column] === value);
            return chain;
          },
          async maybeSingle() {
            if (failRead) return { data: null, error: new Error("read failed") };
            return { data: filters.every((matches) => matches(row)) ? row : null, error: null };
          },
        };
        return chain;
      },
      update(patch: Partial<Row>) {
        const filters: ((candidate: Row) => boolean)[] = [];
        const chain = {
          eq(column: keyof Row, value: string | boolean) {
            filters.push((candidate) => candidate[column] === value);
            return chain;
          },
          async select() {
            if (failUpdate) return { data: null, error: new Error("update failed") };
            if (!filters.every((matches) => matches(row))) return { data: [], error: null };
            Object.assign(row, patch);
            return { data: [{ broadcaster_id: row.broadcaster_id }], error: null };
          },
        };
        return chain;
      },
    };
  },
} as never;

const started = new Date("2026-09-20T10:00:00.000Z");
const first = new Date("2026-09-20T12:00:00.000Z");
const later = new Date("2026-09-20T12:15:00.000Z");

beforeEach(() => {
  row = { broadcaster_id: "b1", stream_id: "s1", is_live: true, stream_started_at: started.toISOString(), stream_ended_at: null };
  failUpdate = false;
  failRead = false;
});

describe("getLiveStream", () => {
  test("names the live stream and when it started", async () => {
    expect(await getLiveStream(client, "b1")).toEqual({ streamId: "s1", startedAt: started });
  });

  test("is null when the channel isn't live", async () => {
    row.is_live = false;
    expect(await getLiveStream(client, "b1")).toBeNull();
  });

  test("throws when the read fails", async () => {
    failRead = true;
    await expect(getLiveStream(client, "b1")).rejects.toThrow("read failed");
  });
});

describe("getLiveStreamOfUser", () => {
  const stream = (is_live: boolean, stream_started_at: string | null, user_id = "u1"): TestRow => ({
    is_live,
    stream_started_at,
    integrations_twitch: { user_id },
  });
  const ask = (...rows: TestRow[]) => getLiveStreamOfUser(createTestClient({ broadcaster_live_status: rows }), "u1");

  test("when the user's own channel went live", async () => {
    const startedAt = "2026-10-01T18:00:00.000Z";
    expect(await ask(stream(true, "2026-10-01T10:00:00.000Z", "u2"), stream(true, startedAt))).toEqual({ startedAt: new Date(startedAt) });
    expect(await ask(stream(true, null))).toEqual({ startedAt: null });
  });

  test("null while it isn't live", async () => {
    expect(await ask(stream(false, "2026-10-01T18:00:00.000Z"), stream(true, null, "u2"))).toBeNull();
  });
});

test("getLiveBroadcasters gives every live stream past the 1000 rows of one request, also when one ends meanwhile", async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => ({
    broadcaster_id: String(100_000 + i),
    stream_id: `s${i}`,
    is_live: true,
    integrations_twitch: { user_id: `u${i}` },
  }));
  const { client: database } = createServerTestClient({ broadcaster_live_status: rows });
  let requests = 0;
  const client = {
    from(table: "broadcaster_live_status") {
      if (++requests === 2) rows[0]!.is_live = false;
      return database.from(table);
    },
  } as unknown as typeof database;

  const live = await getLiveBroadcasters(client);
  expect(live).toHaveLength(1500);
  expect(live).toEqual(rows.map(({ broadcaster_id, stream_id, integrations_twitch }) => ({ broadcaster_id, stream_id, ...integrations_twitch })));
});

describe("markBroadcasterOffline", () => {
  test("clears the live flag and records the end time", async () => {
    expect(await markBroadcasterOffline(client, "b1", first)).toBe(true);
    expect(row).toMatchObject({ is_live: false, stream_ended_at: first.toISOString() });
  });

  test("keeps the first end time when it runs again", async () => {
    await markBroadcasterOffline(client, "b1", first);
    expect(await markBroadcasterOffline(client, "b1", later)).toBe(false);
    expect(row.stream_ended_at).toBe(first.toISOString());
  });

  test("leaves a newer stream alone when it is asked to end an older one", async () => {
    row.stream_id = "s2";
    expect(await markBroadcasterOffline(client, "b1", first, "s1")).toBe(false);
    expect(row).toMatchObject({ is_live: true, stream_ended_at: null });
  });

  test("throws when the write fails", async () => {
    failUpdate = true;
    await expect(markBroadcasterOffline(client, "b1", first)).rejects.toThrow("update failed");
  });
});
