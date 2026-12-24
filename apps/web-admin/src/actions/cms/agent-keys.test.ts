import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { hashAgentKey } from "@repo/cms/agent/key";

// An admin's agent key: made for whoever is signed in, shown once, and only its
// hash reaches the database. The end date and the owner's role are checked by
// the database, with its own pgTAP test.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const KEY = "bbbbbbbb-0000-4000-8000-000000000001";

let signedIn = true;
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!signedIn) throw new Error("Not authorized");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {}, createAdminClient: () => ({}) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const queries = await import("@repo/supabase/queries/cms/agent-keys");
let answer: { data: unknown; error: unknown };
const create = spyOn(queries, "createCmsAgentKey").mockImplementation((async () => answer) as never);
const revoke = spyOn(queries, "revokeCmsAgentKey").mockImplementation((async () => ({ data: null, error: null })) as never);
const adminLog = spyOn(await import("@repo/supabase/queries/platform/admin-actions"), "insertAdminAction").mockImplementation(async () => {});
const logged = spyOn(console, "error").mockImplementation(() => {});
const { createAgentKeyAction, revokeAgentKeyAction } = await import("./agent-keys");

beforeEach(() => {
  signedIn = true;
  answer = { data: { id: KEY, expires_at: "2027-01-21T12:00:00+00:00" }, error: null };
  for (const spy of [create, revoke, logged]) spy.mockClear();
});
afterAll(() => {
  for (const spy of [create, revoke, adminLog, logged]) spy.mockRestore();
  mock.restore();
});

describe("agent keys", () => {
  test("are made for the signed-in admin, and stored as a hash", async () => {
    const { key, error } = await createAgentKeyAction({ name: " Claude ", days: 30 });
    expect(error).toBeNull();
    expect(key).toStartWith("swcms_");
    const stored = create.mock.calls[0]![1];
    expect(stored).toEqual({
      userId: ACTOR,
      name: "Claude",
      publicId: key!.split("_")[1]!,
      keyHash: hashAgentKey(key!),
      days: 30,
    });
    expect(JSON.stringify(stored)).not.toContain(key!.slice(19));
  });

  test("work for 90 days at most, and need a name", async () => {
    for (const input of [{ name: "Claude", days: 91 }, { name: "Claude", days: 365 }, { name: " ", days: 7 }]) {
      const result = await createAgentKeyAction(input);
      expect(result.key).toBeNull();
      expect(result.error).toBeTruthy();
    }
    expect(create).not.toHaveBeenCalled();
  });

  test("are not shown when they couldn't be stored, and not logged either", async () => {
    answer = { data: null, error: { message: "boom", code: "XX000" } };
    const result = await createAgentKeyAction({ name: "Claude", days: 7 });
    expect(result).toEqual({ error: "Couldn't make a key. Try again?", key: null });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("swcms_");
  });

  test("stop at twenty that work, and say what to do about it", async () => {
    answer = { data: null, error: { message: "cms_agent_too_many_keys", code: "P0001" } };
    const result = await createAgentKeyAction({ name: "Claude", days: 7 });
    expect(result).toEqual({ error: "You have 20 keys that work. Turn one off first.", key: null });
    expect(logged).not.toHaveBeenCalled();
  });

  test("can be turned off by id", async () => {
    expect(await revokeAgentKeyAction(KEY)).toEqual({ error: null });
    expect(revoke.mock.calls[0]![1]).toBe(KEY);
    expect((await revokeAgentKeyAction("1")).error).toBe("That key doesn't exist anymore.");
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test("are for admins only", async () => {
    signedIn = false;
    expect((await createAgentKeyAction({ name: "Claude", days: 7 })).error).toBeTruthy();
    expect((await revokeAgentKeyAction(KEY)).error).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
});
