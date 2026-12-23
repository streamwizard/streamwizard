import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// The database queues the refresh together with the change. The action does the
// same refresh right away and names the queued one, and does nothing when
// nothing changed. Merging tags also covers every live post that changed.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const SOURCE = "dddddddd-0000-4000-8000-000000000001";
const TARGET = "dddddddd-0000-4000-8000-000000000002";
const POST = "eeeeeeee-0000-4000-8000-000000000001";
const GUIDE = "eeeeeeee-0000-4000-8000-000000000002";

let answer: { data: unknown; error: unknown };
let rpcs: { name: string; args: unknown }[] = [];
let refreshes: { tags: string[]; mode?: string; queuedIds?: number[] }[] = [];
let reports: unknown[] = [];

/** Only `rpc`: any other call on the client would throw and fail the action. */
const fakeClient = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return answer;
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
await keepAdminLog();
const { createTagAction, deleteCategoryAction, deleteTagAction, mergeTagsAction, saveCategoryAction, saveTagAction } =
  await import("./taxonomy");

const NAMES = { before: null, after: null, refresh_id: 1 };
const change = (id: string, type: string, refresh_id: number) => {
  const footprint = (tag: string) => ({ id, type, category_ids: [], tag_ids: [tag], author_ids: [] });
  return { before: footprint(SOURCE), after: footprint(TARGET), refresh_id };
};

beforeAll(() => {
  spyOn(revalidate, "revalidateCms").mockImplementation(async (tags, mode, options) => {
    refreshes.push({ tags, mode, queuedIds: options?.queuedIds });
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
    answer = { data: [NAMES, change(POST, "blog", 2), change(GUIDE, "guide", 3)], error: null };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: null });
    expect(rpcs).toEqual([{ name: "cms_merge_tags", args: { p_source_id: SOURCE, p_target_id: TARGET, p_cache_tags: ["cms:taxonomy"] } }]);
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]!.mode).toBe("immediate");
    expect(refreshes[0]!.queuedIds).toEqual([1, 2, 3]);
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
    answer = { data: [NAMES], error: null };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: null });
    expect(refreshes).toEqual([{ tags: ["cms:taxonomy"], mode: "immediate", queuedIds: [1] }]);
  });

  test("leaves the posts that don't fit in one request to the queue", async () => {
    const posts = Array.from({ length: 300 }, (_, n) =>
      change(`eeeeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`, "blog", n + 2),
    );
    answer = { data: [NAMES, ...posts], error: null };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: null });
    const [refresh] = refreshes;
    // Six tags are the same for every post, and each post has its own.
    expect(refresh!.tags).toHaveLength(200);
    expect(refresh!.queuedIds).toEqual(Array.from({ length: 195 }, (_, n) => n + 1));
    expect(refresh!.tags).toContain(`cms:content:${posts[193]!.after.id}`);
    expect(refresh!.tags).not.toContain(`cms:content:${posts[194]!.after.id}`);
  });

  test("says so when either tag is gone, and refreshes nothing", async () => {
    answer = { data: null, error: { code: "P0001", message: "cms_not_found" } };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({
      error: "That one doesn't exist anymore. Reload the page.",
    });
    expect(refreshes).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("reports any other failure and shows a general message", async () => {
    answer = { data: null, error: { code: "57014", message: "canceling statement" } };
    expect(await mergeTagsAction(SOURCE, TARGET)).toEqual({ error: "Couldn't merge the tags. Try again?" });
    expect(refreshes).toEqual([]);
    expect(reports).toHaveLength(1);
  });
});

const CATEGORY_INPUT = { name: "Alerts", slug: "", description: "", position: 2 };
const saved = (id: string, refresh_id: number | null) => ({ data: { id, refresh_id }, error: null });
const GONE = { error: "That one doesn't exist anymore. Reload the page." };

describe("categories and tags", () => {
  /** Every change, with the function it calls, the cache tags it makes stale and how. */
  const changes: [string, () => Promise<{ error: string | null }>, unknown, string, string[], string][] = [
    ["renaming a category", () => saveCategoryAction(SOURCE, CATEGORY_INPUT), { id: SOURCE, refresh_id: 7, mode: "stale" }, "cms_save_category", ["cms:taxonomy", `cms:category:${SOURCE}`], "stale"],
    ["moving a category", () => saveCategoryAction(SOURCE, CATEGORY_INPUT), { id: SOURCE, refresh_id: 7, mode: "immediate" }, "cms_save_category", ["cms:taxonomy", `cms:category:${SOURCE}`], "immediate"],
    ["a new category", () => saveCategoryAction(null, CATEGORY_INPUT), { id: SOURCE, refresh_id: 7, mode: "immediate" }, "cms_save_category", ["cms:taxonomy"], "immediate"],
    ["deleting a category", () => deleteCategoryAction(SOURCE), 7, "cms_delete_category", ["cms:taxonomy", `cms:category:${SOURCE}`, "cms:list:all"], "immediate"],
    ["renaming a tag", () => saveTagAction(SOURCE, { name: "Alerts", slug: "" }), { id: SOURCE, refresh_id: 7 }, "cms_save_tag", ["cms:taxonomy", `cms:tag:${SOURCE}`], "stale"],
    ["a new tag", () => saveTagAction(null, { name: "Alerts", slug: "" }), { id: SOURCE, refresh_id: 7 }, "cms_save_tag", ["cms:taxonomy"], "stale"],
    ["a new tag from the editor", () => createTagAction("Alerts"), { id: SOURCE, refresh_id: 7 }, "cms_save_tag", ["cms:taxonomy"], "stale"],
    ["deleting a tag", () => deleteTagAction(SOURCE), 7, "cms_delete_tag", ["cms:taxonomy", `cms:tag:${SOURCE}`, "cms:list:all"], "immediate"],
  ];

  test.each(changes)("%s refreshes what the database queued", async (_, act, data, name, tags, mode) => {
    answer = { data, error: null };
    expect((await act()).error).toBeNull();
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0]).toMatchObject({ name, args: { p_cache_tags: tags } });
    expect(refreshes).toEqual([{ tags, mode, queuedIds: [7] }]);
  });

  test("a save or a delete that changed nothing refreshes nothing", async () => {
    answer = saved(SOURCE, null);
    expect((await saveCategoryAction(SOURCE, CATEGORY_INPUT)).error).toBeNull();
    expect((await saveTagAction(SOURCE, { name: "Alerts", slug: "" })).error).toBeNull();
    answer = { data: null, error: null };
    expect((await deleteCategoryAction(SOURCE)).error).toBeNull();
    expect((await deleteTagAction(SOURCE)).error).toBeNull();
    expect(rpcs).toHaveLength(4);
    expect(refreshes).toEqual([]);
  });

  test("a slug that is taken and one that is gone are said as before", async () => {
    answer = { data: null, error: { code: "23505", message: "duplicate key value" } };
    expect((await saveCategoryAction(SOURCE, CATEGORY_INPUT)).error).toBe('Another category already uses the slug "alerts".');
    expect((await saveTagAction(SOURCE, { name: "Alerts", slug: "" })).error).toBe('Another tag already uses the slug "alerts".');
    answer = { data: null, error: { code: "P0001", message: "cms_not_found" } };
    expect(await saveCategoryAction(SOURCE, CATEGORY_INPUT)).toEqual(GONE);
    expect(await saveTagAction(SOURCE, { name: "Alerts", slug: "" })).toEqual(GONE);
    expect(refreshes).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("the picker gets the new tag", async () => {
    answer = saved(TARGET, 7);
    expect(await createTagAction(" Alerts ")).toEqual({ error: null, tag: { id: TARGET, name: "Alerts" } });
  });
});
