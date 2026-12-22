import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// Merging tags is one database call, and the site is told about every live
// post the database says it changed.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const SOURCE = "dddddddd-0000-4000-8000-000000000001";
const TARGET = "dddddddd-0000-4000-8000-000000000002";
const POST = "eeeeeeee-0000-4000-8000-000000000001";
const GUIDE = "eeeeeeee-0000-4000-8000-000000000002";

let merged: { data: unknown; error: unknown };
let rpcs: { name: string; args: unknown }[] = [];
let refreshes: { tags: string[]; mode?: string }[] = [];
let reports: unknown[] = [];

/** Only `rpc`: any other call on the client would throw and fail the merge. */
const fakeClient = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return merged;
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
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reports.push(error) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const revalidate = await import("@/lib/cms/publish/revalidate");
const { mergeTagsAction } = await import("./taxonomy");

const change = (id: string, type: string) => {
  const footprint = (tag: string) => ({ id, type, category_ids: [], tag_ids: [tag], author_ids: [] });
  return { before: footprint(SOURCE), after: footprint(TARGET) };
};

beforeAll(() => {
  spyOn(revalidate, "revalidateCms").mockImplementation(async (tags, mode) => {
    refreshes.push({ tags, mode });
    return true;
  });
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  rpcs = [];
  refreshes = [];
  reports = [];
});

describe("mergeTagsAction", () => {
  test("refreshes the tag names and the pages of every live post that changed", async () => {
    merged = { data: [change(POST, "blog"), change(GUIDE, "guide")], error: null };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: null });
    expect(rpcs).toEqual([{ name: "cms_merge_tags", args: { p_source_id: SOURCE, p_target_id: TARGET } }]);
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]!.mode).toBe("immediate");
    expect([...refreshes[0]!.tags].sort()).toEqual(
      [
        "cms:taxonomy",
        "cms:sitemap",
        "cms:list:all",
        "cms:list:blog",
        "cms:list:guide",
        `cms:content:${POST}`,
        `cms:content:${GUIDE}`,
        `cms:tag:${SOURCE}`,
        `cms:tag:${TARGET}`,
      ].sort(),
    );
  });

  test("still refreshes the tag names when no live post had the tag", async () => {
    merged = { data: [], error: null };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: null });
    expect(refreshes).toEqual([{ tags: ["cms:taxonomy"], mode: "immediate" }]);
  });

  test("says so when either tag is gone, and refreshes nothing", async () => {
    merged = { data: null, error: { code: "P0001", message: "cms_not_found" } };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({
      error: "That one doesn't exist anymore. Reload the page.",
    });
    expect(refreshes).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("reports any other failure and shows a general message", async () => {
    merged = { data: null, error: { code: "57014", message: "canceling statement" } };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: "Couldn't merge the tags. Try again?" });
    expect(refreshes).toEqual([]);
    expect(reports).toHaveLength(1);
  });
});
