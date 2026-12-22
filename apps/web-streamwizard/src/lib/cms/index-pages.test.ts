import { describe, expect, it } from "bun:test";
import { NO_FILTERS } from "./filters";
import { INDEX_PAGE_SIZE, indexPage, indexPageHref, pageLinks, parsePageNumber, slimCardRow } from "./index-pages";
import type { ContentCard, PublishedCardRow } from "./published";

const cards = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `p${i}` }) as ContentCard);

describe("parsePageNumber", () => {
  it("reads the page, and 1 without one", () => {
    expect(parsePageNumber({})).toBe(1);
    expect(parsePageNumber({ page: "1" })).toBe(1);
    expect(parsePageNumber({ page: "12" })).toBe(12);
    expect(parsePageNumber({ page: ["3", "4"] })).toBe(3);
  });

  it("refuses anything that isn't one", () => {
    for (const page of ["", "0", "-1", "01", "1.5", "2e3", " 2", "abc", "99999999"]) {
      expect(parsePageNumber({ page })).toBeNull();
    }
  });
});

describe("indexPageHref", () => {
  it("keeps page 1 on the bare path and the filters on every page", () => {
    expect(indexPageHref("/blog", NO_FILTERS, 1)).toBe("/blog");
    expect(indexPageHref("/blog", NO_FILTERS, 2)).toBe("/blog?page=2");
    expect(indexPageHref("/blog", { ...NO_FILTERS, q: "obs", tags: ["irl"] }, 3)).toBe("/blog?q=obs&tag=irl&page=3");
    expect(indexPageHref("/blog", { ...NO_FILTERS, q: "obs" }, 1)).toBe("/blog?q=obs");
  });
});

describe("indexPage", () => {
  it("shows every post exactly once, the featured one on top of page 1", () => {
    const list = cards(150);
    // Far enough down to have been on page 2.
    const featured = list[70]!;
    const pages = [1, 2, 3].map((page) => indexPage(list, featured, page)!);
    expect(pages.map((page) => page.featured?.id ?? null)).toEqual(["p70", null, null]);
    const shown = pages.flatMap((page) => [...(page.featured ? [page.featured] : []), ...page.grid]);
    expect(shown).toHaveLength(150);
    expect(new Set(shown.map((card) => card.id)).size).toBe(150);
    expect(pages.map((page) => page.grid.length)).toEqual([60, 60, 29]);
  });

  it("is one page up to the page size", () => {
    const list = cards(INDEX_PAGE_SIZE);
    expect(indexPage(list, null, 1)).toMatchObject({ pageCount: 1, grid: list });
    expect(indexPage(list, list[0]!, 1)).toMatchObject({ pageCount: 1, grid: list.slice(1) });
    expect(indexPage([], null, 1)).toMatchObject({ pageCount: 1, grid: [] });
  });

  it("has no page past the last one", () => {
    expect(indexPage(cards(61), null, 2)?.grid).toHaveLength(1);
    expect(indexPage(cards(61), null, 3)).toBeNull();
    expect(indexPage([], null, 2)).toBeNull();
    expect(indexPage(cards(61), null, null)).toBeNull();
  });
});

describe("pageLinks", () => {
  it("links the ends and the neighbours, and marks what it skips", () => {
    expect(pageLinks(1, 3)).toEqual([1, 2, 3]);
    expect(pageLinks(5, 9)).toEqual([1, "gap", 4, 5, 6, "gap", 9]);
    expect(pageLinks(1, 9)).toEqual([1, 2, "gap", 9]);
    // A lone number is shown instead of a gap in its place.
    expect(pageLinks(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe("slimCardRow", () => {
  const row = (cover: unknown) =>
    ({ title: "Kept", cover, assets: { a: { key: "a.webp" }, b: { key: "b.webp" } } }) as unknown as PublishedCardRow;

  it("keeps the cover's image and drops the ones in the body", () => {
    expect(slimCardRow(row({ asset_id: "a" }))).toMatchObject({ title: "Kept", assets: { a: { key: "a.webp" } } });
    expect(Object.keys(slimCardRow(row({ asset_id: "a" })).assets as object)).toEqual(["a"]);
    expect(slimCardRow(row(null)).assets).toEqual({});
    expect(slimCardRow(row({ asset_id: "gone" })).assets).toEqual({});
  });
});
