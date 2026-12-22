import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { ClaimedPost } from "@/jobs/cms-due-results";

// Same process-wide mock shape as the other rest-api tests.
const reported: { message: string; tag: string }[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (error: Error, tag: string) => {
    reported.push({ message: error.message, tag });
  },
}));

const { settledPosts } = await import("@/jobs/cms-due-results");

const RAW = 'relation "cms_content_published" is in a mood';
const failed = (overrides: Partial<ClaimedPost>): ClaimedPost => ({
  content_id: "11111111-1111-4111-8111-111111111111",
  scheduled_by: null,
  ok: false,
  result: null,
  error: "unknown",
  detail: RAW,
  retry_at: null,
  ...overrides,
});

beforeEach(() => {
  reported.length = 0;
});

describe("settledPosts", () => {
  it("passes a published post on", () => {
    const result = { before: null, after: null };
    expect(settledPosts([failed({ ok: true, result, error: null, detail: null })])).toMatchObject([
      { ok: true, result, error: null },
    ]);
    expect(reported).toEqual([]);
  });

  it("keeps a post that is tried again out of the log channel", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(settledPosts([failed({ error: "temporary", retry_at: "2026-11-03T09:01:00Z" })])).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([]);
    warn.mockRestore();
  });

  it("gives a reason instead of the database's text, and reports the text to us", () => {
    const [post] = settledPosts([failed({})]);
    expect(post?.error).toBe("Something went wrong on our side.");
    expect(JSON.stringify(post)).not.toContain("mood");
    expect(reported).toEqual([{ message: RAW, tag: "cms-scheduler.publish-post" }]);
  });

  it("reports nothing when the post itself was the problem", () => {
    const [post] = settledPosts([failed({ error: "no_author", detail: "cms_invalid: at least one author is required" })]);
    expect(post?.error).toBe("It doesn't have an author. Add one first.");
    expect(reported).toEqual([]);
  });
});
