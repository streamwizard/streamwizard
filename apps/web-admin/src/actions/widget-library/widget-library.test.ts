import { beforeEach, expect, mock, test } from "bun:test";

// Whether an approval still matches the submission is the database's decision
// (pgTAP covers it). Here: only an admin gets there, the approval carries what
// was on their screen, and what they are told.

const ENTRY = "aaaaaaaa-0000-4000-8000-000000000001";
const HASH = "ab".repeat(32);

let answer: { data: unknown; error: unknown };
let isAdmin: boolean;
let rpcs: { name: string; args: unknown }[];
let deleted: string[];
let refreshed: string[];
let reported: string[];

const fakeClient = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return answer;
  },
  from: () => ({
    delete: () => ({
      eq: async (_column: string, id: string) => {
        deleted.push(id);
        return answer;
      },
    }),
  }),
};
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!isAdmin) throw new Error("Not authorized");
    return "aaaaaaaa-0000-4000-8000-0000000000ad";
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_: unknown, tag: string) => void reported.push(tag) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: (path: string) => void refreshed.push(path) }));

const { approveLibraryEntry, rejectLibraryEntry } = await import("./widget-library");

beforeEach(() => {
  isAdmin = true;
  answer = { data: true, error: null };
  rpcs = [];
  deleted = [];
  refreshed = [];
  reported = [];
});

test("someone who isn't an admin gets nowhere", async () => {
  isAdmin = false;
  expect(await approveLibraryEntry({ entryId: ENTRY, reviewHash: HASH })).toEqual({ error: "Forbidden" });
  expect(await rejectLibraryEntry(ENTRY)).toEqual({ error: "Forbidden" });
  expect(rpcs).toEqual([]);
  expect(deleted).toEqual([]);
});

test("an approval names the entry and what was on the admin's screen", async () => {
  expect(await approveLibraryEntry({ entryId: ENTRY, reviewHash: HASH })).toEqual({ error: null });
  expect(rpcs).toEqual([{ name: "approve_widget_library_entry", args: { p_entry_id: ENTRY, p_review_hash: HASH } }]);
  expect(refreshed).toEqual(["/widget-library"]);
});

test("a submission that changed since is not approved, and the page shows what is there now", async () => {
  answer = { data: false, error: null };
  const result = await approveLibraryEntry({ entryId: ENTRY, reviewHash: HASH });
  expect(result.error).toMatch(/changed after this page loaded/);
  expect(refreshed).toEqual(["/widget-library"]);
  expect(reported).toEqual([]);
});

test("an approval without a usable hash never reaches the database", async () => {
  const bad: unknown[] = [
    ENTRY,
    { entryId: ENTRY },
    { entryId: ENTRY, reviewHash: "" },
    { entryId: ENTRY, reviewHash: HASH.toUpperCase() },
    { entryId: ENTRY, reviewHash: `${HASH}00` },
    { entryId: "not-an-id", reviewHash: HASH },
  ];
  for (const input of bad) {
    const result = await approveLibraryEntry(input as Parameters<typeof approveLibraryEntry>[0]);
    expect(result.error).toMatch(/Reload the page/);
  }
  expect(rpcs).toEqual([]);
});

test("a database error is reported and stays out of the answer", async () => {
  answer = { data: null, error: { message: "relation secret" } };
  expect(await approveLibraryEntry({ entryId: ENTRY, reviewHash: HASH })).toEqual({
    error: "Couldn't approve that widget. Try again?",
  });
  expect(await rejectLibraryEntry(ENTRY)).toEqual({ error: "Couldn't reject that widget. Try again?" });
  expect(reported).toEqual(["widget-library.approve", "widget-library.reject"]);
});

test("rejecting deletes the submission", async () => {
  answer = { data: null, error: null };
  expect(await rejectLibraryEntry(ENTRY)).toEqual({ error: null });
  expect(deleted).toEqual([ENTRY]);
  expect(await rejectLibraryEntry("not-an-id")).toEqual({ error: "That widget is gone. Reload the page." });
  expect(deleted).toEqual([ENTRY]);
});
