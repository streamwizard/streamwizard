import { beforeEach, expect, mock, test } from "bun:test";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const KEPT = "cccccccc-0000-4000-8000-000000000003";
const NOTHING = { lockVersion: null, keptRevisionId: null, notes: [] };

let answer: { data: unknown; error: unknown };
let calls: unknown[] = [];
let reports: unknown[] = [];
let isAdmin = true;
const fakeClient = { rpc: async (...call: unknown[]) => (calls.push(call), answer) };

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!isAdmin) throw new Error("Not authorized");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeClient,
  createAdminClient: () => fakeClient,
}));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reports.push(error) }));

await keepAdminLog();
const { discardChangesAction } = await import("./revisions");
const discard = () => discardChangesAction({ id: POST, lockVersion: 7 });

beforeEach(() => {
  answer = { data: { lock_version: 8, left_out: {}, kept_revision_id: KEPT }, error: null };
  calls = [];
  reports = [];
  isAdmin = true;
});

test("discards at the version the admin saw, and says where the old draft is", async () => {
  expect(await discard()).toEqual({ error: null, lockVersion: 8, keptRevisionId: KEPT, notes: [] });
  expect(calls).toEqual([["cms_discard_changes", { p_content_id: POST, p_actor: ACTOR, p_expected_lock_version: 7 }]]);
});

test("names what was deleted since", async () => {
  answer.data = { lock_version: 8, left_out: { tag_ids: [KEPT] }, kept_revision_id: null };
  expect((await discard()).notes).toEqual(["Deleted since that version, so not brought back: 1 tag."]);
});

test("known refusals are told as they are, and not reported", async () => {
  const cases = [
    ["cms_conflict", "The post changed since you opened it. Reload and try again."],
    ["cms_not_found", "That post doesn't exist anymore, or it's in the trash."],
    ["cms_invalid: the post isn't on the site", "This post isn't on the site, so there's nothing to go back to."],
  ];
  for (const [message, error] of cases) {
    answer = { data: null, error: { code: "P0001", message } };
    expect(await discard()).toEqual({ error: error!, ...NOTHING });
  }
  expect(reports).toEqual([]);
});

test("anything else is reported, and the admin sees a plain message", async () => {
  answer = { data: null, error: { code: "57014", message: "canceling statement" } };
  expect(await discard()).toEqual({ error: "Couldn't discard the changes. Try again?", ...NOTHING });
  expect(reports).toHaveLength(1);
});

test("bad input and a non-admin never reach the database", async () => {
  for (const input of [{ id: "x", lockVersion: 7 }, { id: POST }, { id: POST, lockVersion: -1 }, null])
    expect((await discardChangesAction(input as never)).error).toBeTruthy();
  isAdmin = false;
  expect((await discard()).error).toBe("Not authorized");
  expect(calls).toEqual([]);
});
