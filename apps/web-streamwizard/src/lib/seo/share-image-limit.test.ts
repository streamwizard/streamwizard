import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

let address: string | null;
const real = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({
  ...real,
  headers: async () => new Headers(address ? { "cf-connecting-ip": address } : {}),
}));
const site = await import("@/lib/cms/public");
spyOn(site, "getPublishedPost").mockResolvedValue(null);
spyOn(site, "getPublicTaxonomy").mockResolvedValue({ authors: {}, categories: {}, tags: {} } as never);
spyOn(await import("@/lib/workflows/library"), "loadLibraryPage").mockResolvedValue(null);
const draw = spyOn(await import("./og-image"), "renderOgImage").mockImplementation(async () => new Response("card") as never);
afterAll(() => {
  mock.restore();
  mock.module("next/headers", () => real);
});
beforeEach(() => {
  draw.mockClear();
});

const { renderAuthorOgImage, renderCategoryOgImage, renderContentOgImage } = await import("@/lib/cms/og");
const { default: workflowImage } = await import("@/app/(public)/workflows/[slug]/opengraph-image");
const kinds = [
  () => renderContentOgImage("blog", "a"),
  () => renderAuthorOgImage("a"),
  () => renderCategoryOgImage("a"),
  () => workflowImage({ params: Promise.resolve({ slug: "a" }) }),
];

test("an address gets 60 share images a minute, of all kinds together", async () => {
  address = "203.0.113.1";
  for (let n = 0; n < 60; n++) expect((await kinds[n % kinds.length]!()).status).toBe(200);
  for (const kind of kinds) {
    const refused = await kind();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Cache-Control")).toBe("no-store");
  }
  expect(draw).toHaveBeenCalledTimes(60);

  address = "203.0.113.2";
  expect((await kinds[0]!()).status).toBe(200);
});

test("without an address nothing is limited", async () => {
  address = null;
  for (let n = 0; n < 100; n++) expect((await kinds[1]!()).status).toBe(200);
});
