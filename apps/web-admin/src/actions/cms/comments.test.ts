import { beforeEach, describe, expect, mock, test } from "bun:test";

// Who may delete a comment is decided by cms_delete_comment (pgTAP covers it).
// Here: what the admin is told, and which delete buttons they get.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const COMMENT = "cccccccc-0000-4000-8000-000000000003";

let answer: { data: unknown; error: unknown };
let rpcs: { name: string; args: unknown }[] = [];

const fakeClient = {
  rpc: (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return Object.assign(Promise.resolve(answer), { select: async () => answer });
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeClient,
  createAdminClient: () => fakeClient,
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { deleteContentCommentAction, listContentCommentsAction, setContentReviewStateAction } = await import(
  "./comments"
);

beforeEach(() => {
  rpcs = [];
});

describe("listContentCommentsAction", () => {
  const row = {
    id: COMMENT,
    body: "Hi",
    anchor: null,
    section_id: null,
    parent_id: null,
    created_by: ACTOR as string | null,
    created_at: "2026-12-22T10:00:00Z",
    resolved_at: null,
    deleted_at: null as string | null,
  };

  test("only your own comments, and those of deleted accounts, can be deleted", async () => {
    answer = { data: [row, { ...row, created_by: OTHER }, { ...row, created_by: null }], error: null };
    const { comments } = await listContentCommentsAction(POST);
    expect(comments.map((comment) => comment.canDelete)).toEqual([true, false, true]);
  });

  test("a deleted comment says so and can't be deleted again", async () => {
    answer = { data: [{ ...row, body: "", deleted_at: "2026-12-22T11:00:00Z" }], error: null };
    const { comments } = await listContentCommentsAction(POST);
    expect(comments[0]).toMatchObject({ deleted: true, canDelete: false, body: "" });
  });
});

describe("deleteContentCommentAction", () => {
  const remove = (outcome: string) => {
    answer = { data: outcome, error: null };
    return deleteContentCommentAction(POST, COMMENT);
  };

  test("asks the database as the signed-in admin", async () => {
    expect(await remove("deleted")).toEqual({ error: null });
    expect(await remove("emptied")).toEqual({ error: null });
    expect(rpcs[0]).toEqual({
      name: "cms_delete_comment",
      args: { p_content_id: POST, p_comment_id: COMMENT, p_actor: ACTOR },
    });
  });

  test("says why it wasn't deleted", async () => {
    expect(await remove("not_yours")).toEqual({ error: "Only the admin who wrote a comment can delete it." });
    expect(await remove("gone")).toEqual({ error: "That comment is gone." });
  });
});

describe("setContentReviewStateAction", () => {
  test("stores who reviewed it", async () => {
    answer = { data: true, error: null };
    expect(await setContentReviewStateAction(POST, "approved")).toEqual({ error: null });
    expect(rpcs).toEqual([
      { name: "cms_set_review_state", args: { p_content_id: POST, p_state: "approved", p_actor: ACTOR } },
    ]);
  });

  test("says when the post is gone", async () => {
    answer = { data: false, error: null };
    expect(await setContentReviewStateAction(POST, "approved")).toEqual({
      error: "That post doesn't exist anymore.",
    });
  });
});
