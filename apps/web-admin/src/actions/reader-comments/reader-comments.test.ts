import { beforeEach, describe, expect, mock, test } from "bun:test";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// The decisions themselves are the database's (pgTAP covers them). Here: only
// an admin gets there, under their own id, and what they are told.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const READER = "aaaaaaaa-0000-4000-8000-000000000002";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const COMMENT = "cccccccc-0000-4000-8000-000000000003";

let answer: { data: unknown; error: unknown };
let isAdmin: boolean;
let rpcs: { name: string; args: unknown }[];
let refreshed: string[];
let reported: string[];

const fakeClient = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return answer;
  },
};
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!isAdmin) throw new Error("Not authorized");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_: unknown, tag: string) => void reported.push(tag) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: (path: string) => void refreshed.push(path) }));

const { rows: logRows } = await keepAdminLog();
const { moderateReaderCommentAction, setReaderBlockedAction, setReaderCommentsOpenAction } = await import("./reader-comments");

beforeEach(() => {
  isAdmin = true;
  answer = { data: "done", error: null };
  rpcs = [];
  refreshed = [];
  reported = [];
});

// As the database gives it: to the microsecond.
const POSTED_AT = "2026-12-22T10:00:00.123456+00:00";
const approve = { id: COMMENT, action: "approve", expected: "waiting", postedAt: POSTED_AT } as const;

test("someone who isn't an admin gets nowhere", async () => {
  isAdmin = false;
  const results = [
    await moderateReaderCommentAction(approve),
    await setReaderBlockedAction({ userId: READER, blocked: true }),
    await setReaderCommentsOpenAction({ contentId: POST, open: true }),
  ];
  expect(results).toEqual(results.map(() => ({ error: "Not authorized" })));
  expect(rpcs).toEqual([]);
});

describe("deciding about a comment", () => {
  test("sends the admin's own id and what was on their screen", async () => {
    expect(await moderateReaderCommentAction(approve)).toEqual({ error: null });
    expect(rpcs).toEqual([
      {
        name: "moderate_reader_comment",
        args: { p_id: COMMENT, p_action: "approve", p_expected: "waiting", p_posted_at: POSTED_AT, p_actor: ACTOR },
      },
    ]);
    expect(refreshed).toEqual(["/content/reader-comments"]);
  });

  test("says why it was refused, and shows the list as it is now", async () => {
    for (const [data, words] of [
      ["gone", /is gone/],
      ["changed", /Another admin/],
      ["blocked", /Unblock them first/],
    ] as const) {
      refreshed = [];
      answer = { data, error: null };
      expect((await moderateReaderCommentAction(approve)).error).toMatch(words);
      expect(refreshed).toHaveLength(1);
    }
    expect(reported).toEqual([]);
  });

  test("an answer it doesn't know, or an error, is ours to fix", async () => {
    for (const odd of [{ data: "maybe", error: null }, { data: null, error: { message: "relation secret" } }]) {
      answer = odd;
      expect(await moderateReaderCommentAction(approve)).toEqual({ error: "Couldn't save that. Try again." });
    }
    expect(reported).toEqual(["cms.moderate-reader-comment", "cms.moderate-reader-comment"]);
  });

  test("anything it doesn't know goes no further", async () => {
    const { postedAt: _, ...unnamed } = approve;
    for (const bad of [
      { ...approve, id: "x" },
      { ...approve, action: "edit" },
      { ...approve, expected: "gone" },
      { ...approve, postedAt: "yesterday" },
      unnamed,
      null,
    ]) {
      expect((await moderateReaderCommentAction(bad as never)).error).toBeString();
    }
    expect(rpcs).toEqual([]);
  });
});

test("blocking and lifting a block", async () => {
  answer = { data: true, error: null };
  for (const blocked of [true, false]) expect(await setReaderBlockedAction({ userId: READER, blocked })).toEqual({ error: null });
  expect(rpcs.map((call) => call.args)).toEqual([
    { p_user_id: READER, p_blocked: true, p_actor: ACTOR },
    { p_user_id: READER, p_blocked: false, p_actor: ACTOR },
  ]);
  answer = { data: false, error: null };
  expect((await setReaderBlockedAction({ userId: READER, blocked: true })).error).toBe("That account is gone.");
  const row = { actor_user_id: ACTOR, subject_user_id: READER, target: null };
  expect(logRows).toEqual([
    { ...row, action: "reader-comments.block", result: "done" },
    { ...row, action: "reader-comments.unblock", result: "done" },
    { ...row, action: "reader-comments.block", result: "failed" },
  ]);
});

test("opening the comments of a post", async () => {
  expect(await setReaderCommentsOpenAction({ contentId: POST, open: true })).toEqual({ error: null });
  expect(rpcs[0]).toEqual({
    name: "set_reader_comments_open",
    args: { p_content_id: POST, p_open: true, p_actor: ACTOR },
  });
  answer = { data: "gone", error: null };
  expect((await setReaderCommentsOpenAction({ contentId: POST, open: true })).error).toMatch(/doesn't exist/);
  answer = { data: "no_comments", error: null };
  expect((await setReaderCommentsOpenAction({ contentId: POST, open: true })).error).toMatch(/Challenges/);
});
