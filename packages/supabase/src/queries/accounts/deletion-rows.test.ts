import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient } from "../../lib/test-client";
import { accountDeletionRows } from "./deletion-rows";

/** A client whose auth API answers each deleteUser call with the next status (null: it worked). */
function authClient(statuses: (number | null)[]) {
  let calls = 0;
  const answer = async () => {
    const status = statuses[calls++] ?? null;
    return { data: null, error: status === null ? null : Object.assign(new Error(`auth ${status}`), { status }) };
  };
  const client = { auth: { admin: { deleteUser: answer, getUserById: answer } } } as unknown as SupabaseClient<Database>;
  return { rows: accountDeletionRows(client), calls: () => calls };
}

describe("deleteAuthUser", () => {
  it("tries once more when the first try fails", async () => {
    const { rows, calls } = authClient([500, null]);
    await rows.deleteAuthUser("u1");
    expect(calls()).toBe(2);
  });

  it("throws when the second try fails too", async () => {
    const { rows, calls } = authClient([500, 503]);
    await expect(rows.deleteAuthUser("u1")).rejects.toThrow("auth 503");
    expect(calls()).toBe(2);
  });

  it("counts an account that is already gone as deleted", async () => {
    const { rows, calls } = authClient([404]);
    await rows.deleteAuthUser("u1");
    expect(calls()).toBe(1);
  });
});

describe("deleteTicketFiles", () => {
  const files = (author: string, key: string) => ({ author_discord_id: author, author_is_bot: false, attachments: [{ r2_key: key }] });
  /** The database answers `accounts` for the Discord accounts of "u1". */
  const deletedWith = async (accounts: { data: string[] | null; error: Error | null }) => {
    const client = Object.assign(
      createTestClient({ discord_ticket_messages: [files("111", "profile"), files("222", "linked"), files("333", "neighbour")] }),
      { rpc: async (name: string, { p_user_id }: { p_user_id: string }) => (name === "discord_accounts_of_user" && p_user_id === "u1" ? accounts : null) },
    ) as unknown as SupabaseClient<Database>;
    const deleted: string[] = [];
    await accountDeletionRows(client).deleteTicketFiles("u1", async (key) => void deleted.push(key));
    return deleted;
  };

  it("reaches the files of every Discord account of theirs", async () => {
    expect(await deletedWith({ data: ["111", "222"], error: null })).toEqual(["profile", "linked"]);
    expect(await deletedWith({ data: [], error: null })).toEqual([]);
  });

  it("throws when it isn't known which accounts are theirs", async () => {
    await expect(deletedWith({ data: null, error: new Error("db down") })).rejects.toThrow("db down");
  });
});

describe("deleteDiagnosticsFiles", () => {
  it("removes the account's own folder and no other", async () => {
    const removed: string[] = [];
    const listed: string[] = [];
    const bucket = {
      list: async (folder: string) => {
        listed.push(folder);
        const inside: Record<string, string[]> = { u1: ["SWD-AAAA-AAAA"], "u1/SWD-AAAA-AAAA": ["info.txt.gz", "app-log.txt.gz"] };
        return { data: (inside[folder] ?? []).map((name) => ({ name })), error: null };
      },
      remove: async (paths: string[]) => {
        removed.push(...paths);
        return { data: [], error: null };
      },
    };
    const client = { storage: { from: () => bucket } } as unknown as SupabaseClient<Database>;
    await accountDeletionRows(client).deleteDiagnosticsFiles("u1");
    expect(removed).toEqual(["u1/SWD-AAAA-AAAA/info.txt.gz", "u1/SWD-AAAA-AAAA/app-log.txt.gz"]);
    expect(listed.every((folder) => folder.startsWith("u1"))).toBe(true);
  });
});

describe("getAuthUser", () => {
  it("tells a missing account apart from a failed read", async () => {
    expect(await authClient([404]).rows.getAuthUser("u1")).toBeNull();
    await expect(authClient([500]).rows.getAuthUser("u1")).rejects.toThrow("auth 500");
  });
});

describe("dropOwnServerRow", () => {
  it("deletes that one row of theirs and says whether there was one", async () => {
    const row = (guild_id: string, user_id: string) => ({ guild_id, user_id });
    const tables = { discord_servers: [row("own", "u1"), row("g1", "u1")], discord_tickets: [{ guild_id: "own" }] };
    const rows = accountDeletionRows(createTestClient(tables));
    expect(await rows.dropOwnServerRow("u2", "own")).toBe(false);
    expect(tables.discord_servers).toHaveLength(2);
    expect(await rows.dropOwnServerRow("u1", "own")).toBe(true);
    expect(tables).toEqual({ discord_servers: [row("g1", "u1")], discord_tickets: [{ guild_id: "own" }] });
  });
});
