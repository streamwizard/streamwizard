import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { cmsTags, tagsForChange, type PublicFootprint } from "@repo/cms";

// The real cached reads, with a cache and a database of our own under them.
// Every change below is made in the database first: the page has to keep its
// old copy until the tags of that change are refreshed, and no longer.

process.env.SUPABASE_URL ??= "https://db.example";
process.env.SUPABASE_PUBLIC_KEY ??= "test-public-key";
const realAdmin = await import("@repo/supabase/next/admin");
const serviceClient = createClient(process.env.SUPABASE_URL, "test-service-key");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: serviceClient }));

const { loadAuthorPage, loadCategoryPage } = await import("./list-pages");
const { listSitemapEntries } = await import("./public");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SAM = id(1);
const ALEX = id(2);
const OBS = id(11);
const OVERLAYS = id(12);
const ALERTS = id(21);
const SOUND = id(22);

type Row = Record<string, unknown>;
const author = (key: string, slug: string, name: string) => ({
  ...{ id: key, slug, name, role_title: "Editor", bio: `${name} streams.`, social_links: {}, avatar: null },
  deleted_at: null as string | null,
});
const post = (key: string, title: string, fields: Row = {}) => ({
  ...{ content_id: key, type: "blog", slug: title.toLowerCase(), title, author_ids: [SAM], category_ids: [OBS] },
  ...{ tag_ids: [ALERTS], noindex: false, canonical_url: null, assets: {}, cover: null },
  ...{ first_published_at: "2026-10-01T10:00:00Z", content_updated_at: "2026-10-01T10:00:00Z" },
  ...fields,
});

const start = () => ({
  cms_authors: [author(SAM, "sam", "Sam"), author(ALEX, "alex", "Alex")] as Row[],
  cms_categories: [{ id: OBS, slug: "obs", name: "OBS", description: "Scenes and sources." }] as Row[],
  cms_tags: [
    { id: ALERTS, slug: "alerts", name: "Alerts" },
    { id: SOUND, slug: "sound", name: "Sound" },
  ] as Row[],
  cms_content_published: [post(id(31), "First")] as Row[],
});
let db = start();
let reads: string[] = [];

function answer(url: URL): Row[] {
  const table = url.pathname.split("/").pop() as keyof typeof db;
  reads.push(table);
  const contains = (["author_ids", "category_ids"] as const).flatMap((column) => {
    const id = url.searchParams.get(column)?.match(/^cs\.\{(.*)\}$/)?.[1];
    return id ? [{ column, id }] : [];
  });
  const deleted = url.searchParams.get("deleted_at");
  return db[table].filter(
    (row) =>
      contains.every(({ column, id }) => (row[column] as string[]).includes(id)) &&
      (!deleted || (row.deleted_at === null) === (deleted === "is.null")),
  );
}

const cache = new Map<string, { value: unknown; tags: string[] }>();
const incrementalCache = {
  generateSimpleCacheKey: async (key: string) => key,
  get: async (key: string) => (cache.has(key) ? { isStale: false, value: cache.get(key)!.value } : null),
  set: async (key: string, value: unknown, { tags }: { tags: string[] }) => void cache.set(key, { value, tags }),
};
const refresh = (tags: string[]) => {
  for (const [key, entry] of cache) if (entry.tags.some((tag) => tags.includes(tag))) cache.delete(key);
};

const scope = globalThis as { __incrementalCache?: unknown };
const before = scope.__incrementalCache;
let request: { mockRestore(): void };

beforeAll(() => {
  scope.__incrementalCache = incrementalCache;
  request = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) =>
    Response.json(answer(new URL(new Request(input, init).url)))) as typeof fetch);
});
afterAll(() => {
  scope.__incrementalCache = before;
  request.mockRestore();
});
beforeEach(() => {
  db = start();
  cache.clear();
  reads = [];
});

const props = (slug: string) => ({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) });
const authorPage = async (slug: string) => {
  const page = await loadAuthorPage(props(slug));
  return page && { name: page.author.name, posts: page.list.cards.map((card) => card.title) };
};
const footprint = (row: Row): PublicFootprint => ({
  id: row.content_id as string,
  type: "blog",
  categoryIds: row.category_ids as string[],
  tagIds: row.tag_ids as string[],
  authorIds: row.author_ids as string[],
});

describe("an author's page", () => {
  it("gets a post when it goes live, and loses it when it comes off", async () => {
    expect(await authorPage("sam")).toEqual({ name: "Sam", posts: ["First"] });
    const second = post(id(32), "Second");
    db.cms_content_published.push(second);
    expect((await authorPage("sam"))?.posts).toEqual(["First"]);
    refresh(tagsForChange(null, footprint(second)));
    expect((await authorPage("sam"))?.posts).toEqual(["First", "Second"]);

    db.cms_content_published.pop();
    refresh(tagsForChange(footprint(second), null));
    expect((await authorPage("sam"))?.posts).toEqual(["First"]);
  });

  it("follows a post that changes hands, on both pages", async () => {
    expect([await authorPage("sam"), await authorPage("alex")].map((page) => page?.posts)).toEqual([["First"], []]);
    const [first] = db.cms_content_published;
    const moved = { ...first!, author_ids: [ALEX] };
    db.cms_content_published = [moved];
    refresh(tagsForChange(footprint(first!), footprint(moved)));
    expect([await authorPage("sam"), await authorPage("alex")].map((page) => page?.posts)).toEqual([[], ["First"]]);
  });

  it("isn't read again for someone else's post", async () => {
    await authorPage("sam");
    reads = [];
    refresh(tagsForChange(null, footprint(post(id(32), "Second", { author_ids: [ALEX] }))));
    await authorPage("sam");
    expect(reads).toEqual([]);
  });

  // The tags of these are the ones web-admin's actions send; authors.test.ts there pins them.
  const authorTags = [cmsTags.taxonomy, cmsTags.author(SAM)];

  it("moves with a new name and slug", async () => {
    await authorPage("sam");
    Object.assign(db.cms_authors[0]!, { slug: "samira", name: "Samira" });
    refresh(authorTags);
    expect(await authorPage("samira")).toEqual({ name: "Samira", posts: ["First"] });
    expect(await authorPage("sam")).toBeNull();
  });

  it("is gone with the author and back with them, whoever took the slug in between", async () => {
    await authorPage("sam");
    db.cms_authors[0]!.deleted_at = "2026-12-01T10:00:00Z";
    refresh(authorTags);
    expect(await authorPage("sam")).toBeNull();
    db.cms_authors.push(author(id(3), "sam", "Another Sam"));
    refresh([cmsTags.taxonomy]);
    expect(await authorPage("sam")).toEqual({ name: "Another Sam", posts: [] });
  });

  it("shows a merged tag's new name on its cards", async () => {
    const tags = async () => (await loadAuthorPage(props("sam")))?.list.cards[0]?.tags.map((tag) => tag.name);
    expect(await tags()).toEqual(["Alerts"]);
    const [first] = db.cms_content_published;
    db.cms_tags.shift();
    db.cms_content_published = [{ ...first!, tag_ids: [SOUND] }];
    refresh([cmsTags.taxonomy, ...tagsForChange(footprint(first!), footprint(db.cms_content_published[0]!))]);
    expect(await tags()).toEqual(["Sound"]);
  });

  it("doesn't exist for an address nobody has, without asking for posts", async () => {
    expect(await authorPage("nobody")).toBeNull();
    expect(reads).not.toContain("cms_content_published");
  });
});

describe("a category's page", () => {
  const categoryPage = async (slug: string) => {
    const page = await loadCategoryPage(props(slug));
    return page && { name: page.category.name, posts: page.list.cards.map((card) => card.title) };
  };
  const addOverlays = () => {
    db.cms_categories.push({ id: OVERLAYS, slug: "overlays", name: "Overlays", description: null });
  };

  it("has blog posts and guides, and follows them on and off the site", async () => {
    expect(await categoryPage("obs")).toEqual({ name: "OBS", posts: ["First"] });
    const guide = post(id(32), "Guide", { type: "guide" });
    db.cms_content_published.push(guide);
    expect((await categoryPage("obs"))?.posts).toEqual(["First"]);
    refresh(tagsForChange(null, footprint(guide)));
    expect((await categoryPage("obs"))?.posts).toEqual(["First", "Guide"]);
    db.cms_content_published.pop();
    refresh(tagsForChange(footprint(guide), null));
    expect((await categoryPage("obs"))?.posts).toEqual(["First"]);
  });

  it("follows a post that moves to another category, on both pages", async () => {
    addOverlays();
    expect([await categoryPage("obs"), await categoryPage("overlays")].map((page) => page?.posts)).toEqual([["First"], []]);
    const [first] = db.cms_content_published;
    const moved = { ...first!, category_ids: [OVERLAYS] };
    db.cms_content_published = [moved];
    refresh(tagsForChange(footprint(first!), footprint(moved)));
    expect([await categoryPage("obs"), await categoryPage("overlays")].map((page) => page?.posts)).toEqual([[], ["First"]]);
  });

  it("isn't read again for a post in another category", async () => {
    await categoryPage("obs");
    reads = [];
    refresh(tagsForChange(null, footprint(post(id(32), "Second", { category_ids: [OVERLAYS] }))));
    await categoryPage("obs");
    expect(reads).toEqual([]);
  });

  // The tags of these are the ones web-admin's actions send; taxonomy.test.ts there pins them.
  it("moves with a new name, slug and description", async () => {
    await categoryPage("obs");
    Object.assign(db.cms_categories[0]!, { slug: "obs-setup", name: "OBS setup", description: "New." });
    refresh([cmsTags.taxonomy, cmsTags.category(OBS)]);
    expect((await loadCategoryPage(props("obs-setup")))?.category).toEqual({
      ...{ id: OBS, slug: "obs-setup", name: "OBS setup", description: "New." },
    });
    expect(await categoryPage("obs")).toBeNull();
  });

  it("is gone with the category, and so is its name on an author's cards", async () => {
    const onCards = async () => (await loadAuthorPage(props("sam")))?.list.cards[0]?.categories.map((term) => term.name);
    await categoryPage("obs");
    expect(await onCards()).toEqual(["OBS"]);
    db.cms_categories = [];
    db.cms_content_published = [{ ...db.cms_content_published[0]!, category_ids: [] }];
    refresh([cmsTags.taxonomy, cmsTags.category(OBS), cmsTags.listAll]);
    expect(await categoryPage("obs")).toBeNull();
    expect(await onCards()).toEqual([]);
  });
});

describe("the sitemap entries", () => {
  it("know who wrote a post and what it is in, and leave out what search engines shouldn't list", async () => {
    db.cms_content_published.push(
      post(id(32), "Hidden", { noindex: true }),
      post(id(33), "Elsewhere", { canonical_url: "https://example.com/original" }),
    );
    const entries = await listSitemapEntries();
    expect(entries.map((entry) => [entry.slug, entry.authorIds, entry.categoryIds])).toEqual([
      ["first", [SAM], [OBS]],
    ]);
  });
});
