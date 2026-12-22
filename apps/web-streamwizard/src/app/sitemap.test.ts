import { expect, mock, test } from "bun:test";

// The CMS read is the only edge: everything else in the sitemap is pure.
const real = await import("@/lib/cms/public");
mock.module("@/lib/cms/public", () => ({
  ...real,
  listSitemapEntries: async () => [
    { type: "guide", slug: "set-up-alerts", lastModified: "2026-11-01T10:00:00.000Z" },
    { type: "challenge", slug: "random-letter-blocks", lastModified: "2026-12-01T10:00:00.000Z" },
  ],
}));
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
