import { afterAll, expect, mock, test } from "bun:test";

// The CMS read is the only edge: everything else in the sitemap is pure.
const real = { ...(await import("@/lib/cms/public")) };
const author = (id: string, slug: string) => ({
  ...{ id, slug, name: slug, roleTitle: null, avatarKey: null },
  profile: { bio: null, links: [] },
});
mock.module("@/lib/cms/public", () => ({
  ...real,
  listSitemapEntries: async () => [
    { type: "guide", slug: "set-up-alerts", authorIds: ["sam", "old"], categoryIds: ["obs"], lastModified: "2026-11-01T10:00:00.000Z" },
    { type: "challenge", slug: "random-letter-blocks", authorIds: ["sam"], categoryIds: [], lastModified: "2026-12-01T10:00:00.000Z" },
  ],
  getPublicTaxonomy: async () => ({
    authors: {
      sam: { ...author("sam", "sam"), oldSlugs: ["sammy"] },
      new: author("new", "new-here"),
      old: { ...author("old", "gone"), profile: undefined },
    },
    categories: { obs: { slug: "obs", name: "OBS", oldSlugs: ["obs-setup"] }, empty: { slug: "empty", name: "Empty" } },
    tags: {},
  }),
}));
// Other test files read the real ones.
afterAll(() => void mock.module("@/lib/cms/public", () => real));
const { default: sitemap } = await import("./sitemap");

test("lists every CMS index and every published post, challenges included", async () => {
  const urls = (await sitemap()).map((entry) => new URL(entry.url).pathname);
  for (const path of ["/blog", "/guides", "/minecraft-challenges"]) expect(urls).toContain(path);
  expect(urls).toContain("/guides/set-up-alerts");
  expect(urls).toContain("/minecraft-challenges/random-letter-blocks");
});

test("dates an index by its newest post", async () => {
  const index = (await sitemap()).find((entry) => new URL(entry.url).pathname === "/minecraft-challenges");
  expect(index?.lastModified).toEqual(new Date("2026-12-01T10:00:00.000Z"));
});

test("lists an author with a post at their current address, dated by their newest one, and nobody else", async () => {
  const authors = (await sitemap()).filter((entry) => entry.url.includes("/authors/"));
  expect(authors.map((entry) => new URL(entry.url).pathname)).toEqual(["/authors/sam"]);
  expect(authors[0]?.lastModified).toEqual(new Date("2026-12-01T10:00:00.000Z"));
});

test("lists a category with a post in it at its current address, not an empty one", async () => {
  const categories = (await sitemap()).filter((entry) => entry.url.includes("/categories/"));
  expect(categories.map((entry) => new URL(entry.url).pathname)).toEqual(["/categories/obs"]);
});
