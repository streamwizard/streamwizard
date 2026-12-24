import { beforeEach, describe, expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import {
  clearTwitchDisconnect,
  confirmTwitchDisconnectNotice,
  listTwitchDisconnects,
  recordTwitchDisconnect,
} from "./twitch-disconnects";

const FIRST = new Date("2026-12-01T12:00:00.000Z");
const LATER = new Date("2026-12-03T12:00:00.000Z");
const NOTIFIED = { notified_at: "2026-12-01T13:00:00.000Z", deletion_due_at: "2026-12-08T13:00:00.000Z" };

let tables: { twitch_disconnects: TestRow[] };
const client = () => createTestClient(tables);
/** Another user who waits too. Nothing here may touch their row. */
const neighbour = () => ({ user_id: "neighbour", disconnected_at: FIRST.toISOString(), ...NOTIFIED });

beforeEach(() => {
  tables = { twitch_disconnects: [neighbour(), { user_id: "u1", disconnected_at: FIRST.toISOString(), ...NOTIFIED }] };
});

describe("twitch disconnects", () => {
  test("the same event again doesn't start the wait over", async () => {
    await recordTwitchDisconnect(client(), "u1", FIRST);
    expect(tables.twitch_disconnects[1]).toMatchObject({ disconnected_at: FIRST.toISOString(), ...NOTIFIED });
  });

  test("a later disconnect starts it over, for that user only", async () => {
    await recordTwitchDisconnect(client(), "u1", LATER);
    expect(tables.twitch_disconnects).toEqual([
      neighbour(),
      { user_id: "u1", disconnected_at: LATER.toISOString(), notified_at: null, deletion_due_at: null },
    ]);
  });

  test("clearing takes that disconnect, not a newer one or another user's", async () => {
    const seen = { userId: "u1", disconnectedAt: FIRST.toISOString() };
    await recordTwitchDisconnect(client(), "u1", LATER);
    await clearTwitchDisconnect(client(), seen);
    expect(tables.twitch_disconnects).toHaveLength(2);

    await clearTwitchDisconnect(client(), { ...seen, disconnectedAt: LATER.toISOString() });
    expect(tables.twitch_disconnects).toEqual([neighbour()]);
  });

  test("an email about an older disconnect doesn't count for a newer one", async () => {
    await recordTwitchDisconnect(client(), "u1", LATER);
    const seen = { userId: "u1", disconnectedAt: FIRST.toISOString() };
    expect(await confirmTwitchDisconnectNotice(client(), seen, LATER, LATER)).toBe(false);
    expect((await listTwitchDisconnects(client(), 10)).find((row) => row.userId === "u1")?.deletionDueAt).toBeNull();
  });

  test("a user who is already gone is no error, any other failure is", async () => {
    const failing = (code: string) => ({ from: () => ({ upsert: async () => ({ error: { code, message: code } }) }) }) as never;
    expect(await recordTwitchDisconnect(failing("23503"), "u1", FIRST)).toBe(false);
    await expect(recordTwitchDisconnect(failing("42P01"), "u1", FIRST)).rejects.toMatchObject({ code: "42P01" });
  });
});
