import { beforeEach, expect, mock, test } from "bun:test";

const id = (n: number) => `e6790000-0000-4000-8000-00000000000${n}`;
const row = (n: number, more: object = {}) => ({
  id: id(n),
  type: "blog",
  status: "draft",
  title: `Post ${n}`,
  deleted_at: null,
  ...more,
});

let allowed: boolean;
let failing: boolean;
let searches: { search: string; pageSize: number }[] = [];
let lookups: string[][] = [];
let reported: string[] = [];
let rows: ReturnType<typeof row>[] = [];

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!allowed) throw new Error("Not authorized");
    return "admin";
  },
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_: unknown, tag: string) => reported.push(tag) }));
const realSearch = await import("@repo/supabase/queries/cms/search");
mock.module("@repo/supabase/queries/cms/search", () => ({
  ...realSearch,
  searchCmsContent: async (_: unknown, filters: { search: string }, _page: number, pageSize: number) => {
    searches.push({ ...filters, pageSize });
    if (failing) return { data: [], error: new Error("db detail") };
    return { data: rows.map((one) => ({ ...one, section_title: "Audio", snippet: "around it" })), error: null };
  },
}));
const realContent = await import("@repo/supabase/queries/cms/content");
mock.module("@repo/supabase/queries/cms/content", () => ({
  ...realContent,
  listCmsContentByIds: async (_: unknown, ids: string[]) => {
    lookups.push(ids);
    return { data: rows, error: null };
  },
}));

const { recentPostsForPalette, searchPostsForPalette } = await import("./search");

beforeEach(() => {
  allowed = true;
  failing = false;
  searches = [];
  lookups = [];
  reported = [];
  rows = [];
});

test("a search returns a handful of posts and where they matched", async () => {
  rows = [row(1)];
  expect(await searchPostsForPalette("  mixer ")).toEqual({
    data: [
      { id: id(1), type: "blog", status: "draft", title: "Post 1", match: { section: "Audio", snippet: "around it" } },
    ],
    error: null,
  });
  expect(searches).toEqual([{ search: "mixer", pageSize: 6 }]);
});

test("one letter isn't searched for, and a long text is cut", async () => {
  expect(await searchPostsForPalette(" a ")).toEqual({ data: [], error: null });
  expect(searches).toEqual([]);
  await searchPostsForPalette("x".repeat(5000));
  expect(searches[0]?.search).toHaveLength(300);
});

test("nothing is looked up for someone who isn't an admin", async () => {
  allowed = false;
  expect(await searchPostsForPalette("mixer")).toEqual({ data: null, error: "Not authorized" });
  expect(await recentPostsForPalette([id(1)])).toEqual({ data: null, error: "Not authorized" });
  expect([...searches, ...lookups]).toEqual([]);
});

test("a database error is reported, and its text stays on the server", async () => {
  failing = true;
  expect(await searchPostsForPalette("mixer")).toEqual({ data: null, error: "Couldn't search posts. Try again?" });
  expect(reported).toEqual(["cms.palette-search"]);
});

test("recent posts keep the order they were opened in, without the trashed ones", async () => {
  rows = [row(1), row(2, { deleted_at: "2026-12-22T10:00:00Z" }), row(3)];
  const { data } = await recentPostsForPalette([id(3), id(2), id(4), id(1)]);
  expect(data?.map((post) => post.id)).toEqual([id(3), id(1)]);
});

test("recent posts only take a short list of ids", async () => {
  for (const bad of [["nope"], Array.from({ length: 6 }, () => id(1)), "text"]) {
    expect((await recentPostsForPalette(bad as string[])).error).not.toBeNull();
  }
  expect(lookups).toEqual([]);
});
