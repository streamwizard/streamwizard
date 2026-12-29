import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { ClaimedPost } from "@/modules/cms/due-results";

// Same process-wide mock shape as the other rest-api tests.
const reported: { message: string; tag: string }[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (error: Error, tag: string) => {
    reported.push({ message: error.message, tag });
  },
}));

const { settledPost } = await import("@/modules/cms/due-results");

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

describe("settledPost", () => {
  it("passes a published post on", () => {
    const result = { before: null, after: null };
    expect(settledPost(failed({ ok: true, result, error: null, detail: null }))).toMatchObject({
      ok: true,
      result,
      error: null,
    });
    expect(reported).toEqual([]);
  });

  it("keeps a post that is tried again out of the log channel", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(settledPost(failed({ error: "temporary", retry_at: "2026-11-03T09:01:00Z" }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([]);
    warn.mockRestore();
  });

  it("gives a reason instead of the database's text, and reports the text to us", () => {
    const post = settledPost(failed({}));
    expect(post?.error).toBe("Something went wrong on our side.");
    expect(JSON.stringify(post)).not.toContain("mood");
    expect(reported).toEqual([{ message: RAW, tag: "cms-scheduler.publish-post" }]);
  });

  it("reports nothing when the post itself was the problem", () => {
    const post = settledPost(failed({ error: "no_author", detail: "cms_invalid: at least one author is required" }));
    expect(post?.error).toBe("It doesn't have an author. Add one first.");
    expect(reported).toEqual([]);
  });

  it("names what the checks found, and doesn't report that to us", () => {
    const post = settledPost(failed({ error: "not_ready", detail: null }), ["Pick a cover image."]);
    expect(post?.error).toBe("It doesn't pass the checks anymore. Pick a cover image.");
    expect(reported).toEqual([]);
  });

  it("reports a post this deploy couldn't read", () => {
    expect(settledPost(failed({ error: "too_new", detail: "written by a newer deploy" }))?.error).toContain("newer version");
    expect(reported).toHaveLength(1);
  });
});
