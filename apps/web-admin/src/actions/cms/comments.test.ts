import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// Who may delete a comment is decided by cms_delete_comment (pgTAP covers it).
// Here: what the admin is told, and which delete buttons they get.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const COMMENT = "cccccccc-0000-4000-8000-000000000003";

let answer: { data: unknown; error: unknown };
let rpcs: { name: string; args: unknown }[] = [];
/** What loading the post answers, or throws. */
let post: () => unknown;

const query = { select: () => query, eq: () => query, order: () => query, maybeSingle: async () => post() };
const fakeClient = {
  from: () => query,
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

const {
  addContentCommentAction,
  deleteContentCommentAction,
  listContentCommentsAction,
  setContentReviewStateAction,
} = await import("./comments");

beforeEach(() => {
  rpcs = [];
});

const row = {
  id: COMMENT,
  body: "Hi",
  anchor: null,
  quote: null as string | null,
  quote_place: null as unknown,
  section_id: null,
  parent_id: null,
  created_by: ACTOR as string | null,
  created_at: "2026-12-22T10:00:00Z",
  resolved_at: null,
  deleted_at: null as string | null,
};

describe("addContentCommentAction", () => {
  const heading = { type: "heading", attrs: { level: 2, anchor: "audio" }, content: [{ type: "text", text: "Audio" }] };
  const emptyRow = { sections: [], credits: [], categories: [], tags: [], related: [] };
  const added = () => rpcs.find((call) => call.name === "cms_add_comment")?.args as Record<string, unknown>;

  beforeEach(() => {
    answer = { data: row, error: null };
    post = () => ({ data: { ...emptyRow, body: { type: "doc", content: [heading] } }, error: null });
  });

  test("stores it under the id the browser sent, with the heading's text for the message", async () => {
    const result = await addContentCommentAction({ id: COMMENT, contentId: POST, body: " Hi ", anchor: "audio" });
    expect(result).toMatchObject({ error: null, comment: { id: COMMENT, canDelete: true } });
    expect(added()).toMatchObject({
      p_id: COMMENT,
      p_content_id: POST,
      p_author: ACTOR,
      p_body: "Hi",
      p_anchor: "audio",
      p_section: "Audio",
      p_mentions: [],
    });
  });

  test("a tab from before ids can still comment", async () => {
    expect((await addContentCommentAction({ contentId: POST, body: "Hi" })).error).toBeNull();
    expect(added().p_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("mentioned admins go along by user id", async () => {
    const mentionable = await import("@/lib/cms/mentionable-admins");
    const find = spyOn(mentionable, "findMentions").mockImplementation(async () => [OTHER]);
    try {
      await addContentCommentAction({ contentId: POST, body: "@lee look" });
      expect(find).toHaveBeenCalledWith("@lee look", ACTOR);
      expect(added()).toMatchObject({ p_body: "@lee look", p_mentions: [OTHER] });
    } finally {
      find.mockRestore();
    }
  });

  test("the text it is about goes along, except in a reply", async () => {
    const quote = { text: "Open OBS.", before: "First. ", after: "", count: 1, cut: false };
    const { text, ...place } = quote;
    answer = { data: { ...row, quote: text, quote_place: place }, error: null };
    const result = await addContentCommentAction({ contentId: POST, body: "Still true?", quote });
    expect(result).toMatchObject({ error: null, comment: { quote } });
    expect(added()).toMatchObject({ p_quote: text, p_quote_place: place });

    rpcs = [];
    post = () => ({ data: { id: COMMENT, parent_id: null }, error: null });
    await addContentCommentAction({ contentId: POST, body: "Yes", parentId: COMMENT, quote });
    expect(added()).toMatchObject({ p_parent_id: COMMENT, p_quote: undefined, p_quote_place: undefined });
  });

  test("a text that is too long isn't stored", async () => {
    const quote = { text: "x".repeat(301), before: "", after: "", count: 1, cut: false };
    expect((await addContentCommentAction({ contentId: POST, body: "Hi", quote })).error).toBeTruthy();
    expect(rpcs).toEqual([]);
  });

  test("a heading that can't be looked up doesn't stop the comment", async () => {
    post = () => {
      throw new Error("no connection");
    };
    expect((await addContentCommentAction({ contentId: POST, body: "Hi", anchor: "audio" })).error).toBeNull();
    expect(added()).toMatchObject({ p_anchor: "audio", p_section: undefined });
  });
});

describe("listContentCommentsAction", () => {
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
