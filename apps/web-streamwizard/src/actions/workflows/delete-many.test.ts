import { beforeEach, expect, mock, test } from "bun:test";

// Deleting several workflows at once: each on its own, and what is said when one didn't work.

const [ONE, TWO] = ["4a1f0c2e", "9b2f0c2e"].map((start) => `${start}-8b7d-4c3a-9e5f-1d2c3b4a5e6f`) as [string, string];
let deleted: string[] = [];
let failing: string[] = [];
let signedIn = true;

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {} } : null) }));
const realManage = await import("./manage");
mock.module("@/actions/workflows/manage", () => ({
  ...realManage,
  deleteWorkflow: async (id: string) => (deleted.push(id), failing.includes(id) ? { success: false, error: "No" } : { success: true, error: null }),
}));
const { deleteWorkflows } = await import("./delete-many");

beforeEach(() => {
  [deleted, failing, signedIn] = [[], [], true];
});

test("deletes each of them once", async () => {
  expect(await deleteWorkflows([ONE, TWO, ONE])).toEqual({ success: true, error: null });
  expect(deleted).toEqual([ONE, TWO]);
});

test("goes on after one that didn't work, and says so", async () => {
  failing = [ONE];
  expect((await deleteWorkflows([ONE, TWO])).error).toContain("Some workflows couldn't be deleted");
  expect(deleted).toEqual([ONE, TWO]);
});

test("gives the reason itself when none of them went", async () => {
  failing = [ONE, TWO];
  expect((await deleteWorkflows([ONE, TWO])).error).toBe("No");
});

test("refuses without a session, an empty list, and what isn't an id", async () => {
  expect((await deleteWorkflows([])).success).toBe(false);
  expect((await deleteWorkflows([ONE, "nope"])).success).toBe(false);
  signedIn = false;
  expect((await deleteWorkflows([ONE])).error).toContain("sign in again");
  expect(deleted).toEqual([]);
});
