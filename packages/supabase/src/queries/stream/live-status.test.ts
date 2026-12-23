import { beforeEach, describe, expect, test } from "bun:test";
import { markBroadcasterOffline } from "./live-status";

// The fake keeps one broadcaster_live_status table in memory and applies the
// filters the query sends, so these tests check when the row is left alone.

type Row = { broadcaster_id: string; stream_id: string | null; is_live: boolean; stream_ended_at: string | null };

let row: Row;
let failUpdate: boolean;

const client = {
  from(table: string) {
    expect(table).toBe("broadcaster_live_status");
    return {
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

const first = new Date("2026-09-20T12:00:00.000Z");
const later = new Date("2026-09-20T12:15:00.000Z");

beforeEach(() => {
  row = { broadcaster_id: "b1", stream_id: "s1", is_live: true, stream_ended_at: null };
  failUpdate = false;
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
