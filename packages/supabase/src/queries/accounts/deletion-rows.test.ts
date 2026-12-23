import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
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

describe("getAuthUser", () => {
  it("tells a missing account apart from a failed read", async () => {
    expect(await authClient([404]).rows.getAuthUser("u1")).toBeNull();
    await expect(authClient([500]).rows.getAuthUser("u1")).rejects.toThrow("auth 500");
  });
});
