import { beforeEach, describe, expect, test } from "bun:test";
import { getDeletedUserIdByTwitchUserId } from "./deleted-user";

// Reads the user.deleted event that outlives an account. The fake applies the
// filters the query sends to an in-memory platform_events table.

type Row = { id: number; event_type: string; subject_user_id: string; payload: { twitch_user_id?: string }; created_at: string };

const event = (id: number, event_type: string, subject_user_id: string, twitch_user_id?: string): Row => ({
  id,
  event_type,
  subject_user_id,
  payload: { twitch_user_id },
  created_at: `2026-12-0${id}T00:00:00.000Z`,
});

let rows: Row[];
let failure: Error | null;
/** Users with an integrations_twitch row now. */
let connected: string[];
let connectedFailure: Error | null;

const client = {
  from(table: string) {
    if (table === "integrations_twitch") {
      return {
        select: () => ({
          eq: (_column: "user_id", userId: string) => ({
            maybeSingle: async () => ({
              data: connected.includes(userId) ? { twitch_user_id: "tw-other" } : null,
              error: connectedFailure,
            }),
          }),
        }),
      };
    }
    expect(table).toBe("platform_events");
    let matched = [...rows];
    const chain = {
      select: () => chain,
      eq(column: string, value: string) {
        matched = matched.filter((row) =>
          column === "payload->>twitch_user_id" ? row.payload.twitch_user_id === value : row[column as keyof Row] === value,
        );
        return chain;
      },
      order(column: "created_at", { ascending }: { ascending: boolean }) {
        matched.sort((a, b) => a[column].localeCompare(b[column]) * (ascending ? 1 : -1));
        return chain;
      },
      limit(count: number) {
        matched = matched.slice(0, count);
        return chain;
      },
      maybeSingle: async () => (failure ? { data: null, error: failure } : { data: matched[0] ?? null, error: null }),
    };
    return chain;
  },
} as never;

beforeEach(() => {
  failure = null;
  connected = [];
  connectedFailure = null;
  rows = [
    event(1, "user.deleted", "u-old", "tw1"),
    event(2, "user.deleted", "u-new", "tw1"),
    event(3, "user.deleted", "u-other", "tw2"),
    event(4, "user.signed_up", "u-live", "tw3"),
  ];
});

describe("getDeletedUserIdByTwitchUserId", () => {
  test("names the last user a Twitch account belonged to", async () => {
    expect(await getDeletedUserIdByTwitchUserId(client, "tw1")).toBe("u-new");
  });

  test("names nobody for a Twitch account without a deletion", async () => {
    expect(await getDeletedUserIdByTwitchUserId(client, "tw3")).toBeNull();
  });

  test("names nobody when that user has a Twitch account connected now", async () => {
    connected = ["u-new"];
    expect(await getDeletedUserIdByTwitchUserId(client, "tw1")).toBeNull();
  });

  test("throws when the connection can't be read", async () => {
    connectedFailure = new Error("db down");
    await expect(getDeletedUserIdByTwitchUserId(client, "tw1")).rejects.toThrow("db down");
  });

  test("throws on a failed read, so it never reads as nobody", async () => {
    failure = new Error("db down");
    await expect(getDeletedUserIdByTwitchUserId(client, "tw1")).rejects.toThrow("db down");
  });
});
