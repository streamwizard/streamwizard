import { beforeEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listBannedUserIds } from "./banned-accounts";

const FUTURE = "2126-01-01T00:00:00Z";

/** Ban records by user id. */
let recorded: string[];
/** What the sign-in service says per user id: until when, or an error. */
let auth: Record<string, { until?: string | null; status?: number }>;
let recordsFail: boolean;
let asked: string[];

const client = {
  from: () => ({
    select: () => ({
      in: async (_column: string, ids: string[]) =>
        recordsFail
          ? { data: null, error: new Error("db down") }
          : { data: recorded.filter((id) => ids.includes(id)).map((user_id) => ({ user_id })), error: null },
    }),
  }),
  auth: {
    admin: {
      getUserById: async (id: string) => {
        asked.push(id);
        const { until, status } = auth[id]!;
        return status
          ? { data: { user: null }, error: Object.assign(new Error("auth"), { status }) }
          : { data: { user: { banned_until: until } }, error: null };
      },
    },
  },
} as unknown as SupabaseClient<Database>;

beforeEach(() => {
  recorded = ["banned"];
  auth = { banned: { until: FUTURE } };
  recordsFail = false;
  asked = [];
});

describe("listBannedUserIds", () => {
  it("lists only the users who are banned, and asks about nobody without a ban record", async () => {
    expect(await listBannedUserIds(client, ["banned", "fine"])).toEqual(new Set(["banned"]));
    expect(asked).toEqual(["banned"]);
  });

  it("leaves out a record that outlived its ban, or its account", async () => {
    recorded = ["lifted", "expired", "gone"];
    auth = { lifted: { until: null }, expired: { until: "2020-01-01T00:00:00Z" }, gone: { status: 404 } };
    expect(await listBannedUserIds(client, recorded)).toEqual(new Set());
  });

  it("throws when either lookup fails, so nobody is taken for banned", async () => {
    auth = { banned: { status: 500 } };
    await expect(listBannedUserIds(client, ["banned"])).rejects.toThrow("auth");
    recordsFail = true;
    await expect(listBannedUserIds(client, ["banned"])).rejects.toThrow("db down");
  });
});
