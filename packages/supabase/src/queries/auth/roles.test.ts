import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { grantAdminRole } from "./roles";

function fakeClient(insertResult: unknown, existingId: string | null) {
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "select", "eq"]) chain[method] = () => chain;
  chain.insert = () => ({ select: () => ({ single: async () => insertResult }) });
  chain.maybeSingle = async () => ({ data: existingId ? { id: existingId } : null, error: null });
  return chain as unknown as SupabaseClient<Database>;
}

describe("grantAdminRole", () => {
  test("a new grant is created", async () => {
    expect(await grantAdminRole(fakeClient({ data: { id: "r1" }, error: null }, null), "u1")).toEqual({ id: "r1", created: true });
  });

  test("a grant that lost the race returns the winner's row, not created", async () => {
    const duplicate = { data: null, error: { code: "23505", message: "duplicate key" } };
    expect(await grantAdminRole(fakeClient(duplicate, "r0"), "u1")).toEqual({ id: "r0", created: false });
  });

  test("other errors throw", async () => {
    const broken = { data: null, error: { code: "42501", message: "denied" } };
    await expect(grantAdminRole(fakeClient(broken, null), "u1")).rejects.toMatchObject({ code: "42501" });
  });
});
