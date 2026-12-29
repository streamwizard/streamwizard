import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

let address: string;
/** Who our proxy says is calling: one of Cloudflare's servers, or a visitor that came straight to us. */
let caller: string;
const real = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({
  ...real,
  headers: async () => new Headers({ "x-forwarded-for": caller, "cf-connecting-ip": address }),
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
  caller = "172.68.10.20";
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

test("without Cloudflare it counts the address our proxy saw", async () => {
  caller = "198.51.100.7";
  for (let n = 0; n < 60; n++) {
    address = `203.0.113.${100 + n}`;
    expect((await kinds[1]!()).status).toBe(200);
  }
  expect((await kinds[1]!()).status).toBe(429);

  caller = "198.51.100.8";
  expect((await kinds[1]!()).status).toBe(200);
});
