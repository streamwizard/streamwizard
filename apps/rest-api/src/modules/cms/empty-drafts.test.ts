import { beforeEach, describe, expect, it, mock } from "bun:test";

// Same process-wide mock shape as the other rest-api tests.
let reported: string[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, tag: string) => {
    reported.push(tag);
  },
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createEmptyDraftsSweeper, MAX_DRAFTS_PER_SWEEP } = await import("@/modules/cms/empty-drafts");

beforeEach(() => {
  reported = [];
});

// Which drafts count as empty is the database's: supabase/tests/database/cms_empty_drafts.test.sql.
describe("empty CMS drafts", () => {
  it("asks for the ones nobody touched for a day", async () => {
    const asked: [string, number][] = [];
    const sweeper = createEmptyDraftsSweeper({
      trash: async (untouchedFor, limit) => {
        asked.push([untouchedFor, limit]);
        return ["a", "b"];
      },
    });
    expect(await sweeper.sweep()).toEqual(["a", "b"]);
    expect(asked).toEqual([["1 day", MAX_DRAFTS_PER_SWEEP]]);
  });

  it("reports a run that failed", async () => {
    const sweeper = createEmptyDraftsSweeper({
      trash: async () => {
        throw new Error("database down");
      },
    });
    expect(await sweeper.sweep()).toEqual([]);
    expect(reported).toEqual(["cms-empty-drafts.sweep"]);
  });
});
