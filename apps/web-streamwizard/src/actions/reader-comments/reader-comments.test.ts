import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

// The database decides (pgTAP: reader_comments.test.sql). Here: it is asked as
// the reader, with a clean text, and its answer is put into words.

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const POST = "eeeeeeee-0000-4000-8000-000000000001";

let signedIn: boolean;
let answer: { data: unknown; error: unknown };
let rpcs: { name: string; args: unknown }[];
let reported: string[];

const supabase = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return answer;
  },
};
const real = { auth: { ...(await import("@/lib/auth")) }, sentry: { ...(await import("@repo/sentry")) } };
mock.module("@/lib/auth", () => ({ ...real.auth, tryAuthContext: async () => (signedIn ? { supabase } : null) }));
mock.module("@repo/sentry", () => ({ ...real.sentry, reportError: (_: unknown, tag: string) => void reported.push(tag) }));
afterAll(() => {
  mock.module("@/lib/auth", () => real.auth);
  mock.module("@repo/sentry", () => real.sentry);
});
const { deleteReaderCommentAction, postReaderCommentAction, reportReaderCommentAction } = await import("./reader-comments");

const post = (body: string) => postReaderCommentAction({ id: ID, contentId: POST, body });

beforeEach(() => {
  signedIn = true;
  answer = { data: "visible", error: null };
  rpcs = [];
  reported = [];
});

test("signed out, nothing reaches the database", async () => {
  signedIn = false;
  for (const result of [await post("Hi"), await deleteReaderCommentAction(ID), await reportReaderCommentAction(ID)]) {
    expect(result).toEqual({ success: false, error: expect.stringContaining("signed out") });
  }
  expect(rpcs).toEqual([]);
});

describe("posting", () => {
  test("sends the cleaned text and says whether it waits", async () => {
    answer.data = "waiting";
    expect(await post(" Hi\u202E there \r\n")).toEqual({ success: true, data: { state: "waiting", body: "Hi there" } });
    expect(rpcs).toEqual([{ name: "post_reader_comment", args: { p_id: ID, p_content_id: POST, p_body: "Hi there" } }]);
  });

  test("a text that can't be posted goes no further", async () => {
    expect(await post(" \u200B ")).toEqual({ success: false, error: "Write something first." });
    expect(await post("x".repeat(1001))).toEqual({ success: false, error: "Keep it under 1000 characters." });
    expect((await postReaderCommentAction({ id: "x", contentId: POST, body: "Hi" })).success).toBe(false);
    expect((await postReaderCommentAction(null as never)).success).toBe(false);
    expect(rpcs).toEqual([]);
  });

  test("every refusal is a sentence, not a report", async () => {
    for (const refusal of ["signed_out", "blocked", "no_twitch", "closed", "too_fast", "too_many_waiting"]) {
      answer.data = refusal;
      const result = await post("Hi");
      expect(result).toEqual({ success: false, error: expect.stringMatching(/^[A-Z].+\.$/) });
      expect(result).not.toMatchObject({ error: "That didn't work. Try again?" });
    }
    expect(reported).toEqual([]);
  });

  test("anything else is ours to look at, without a word of it in the answer", async () => {
    for (const odd of [{ data: null, error: { message: "relation secret" } }, { data: "maybe", error: null }]) {
      answer = odd;
      expect(await post("Hi")).toEqual({ success: false, error: "That didn't work. Try again?" });
    }
    expect(reported).toEqual(["reader-comments.post", "reader-comments.post"]);
  });
});

test("deleting one that was gone already is fine", async () => {
  answer.data = false;
  expect(await deleteReaderCommentAction(ID)).toEqual({ success: true, data: undefined });
  expect(rpcs).toEqual([{ name: "delete_own_reader_comment", args: { p_id: ID } }]);
});

test("reporting", async () => {
  answer.data = "reported";
  expect((await reportReaderCommentAction(ID)).success).toBe(true);
  for (const refusal of ["gone", "own", "blocked", "too_fast", "signed_out"]) {
    answer.data = refusal;
    expect((await reportReaderCommentAction(ID)).success).toBe(false);
  }
  expect(reported).toEqual([]);
});
