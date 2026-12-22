import { describe, expect, it } from "bun:test";
import { INDEX_PAGE_SIZE } from "./index-pages";
import { postList, postListMetadata, shortDescription } from "./post-list";
import type { ListedRow } from "./published";

const row = (n: number, fields: Partial<ListedRow> = {}) =>
  ({
    ...{ content_id: `id-${n}`, type: "blog", slug: `post-${n}`, title: `Post ${n}`, author_ids: [], tag_ids: [] },
    ...{ category_ids: [], noindex: false, canonical_url: null, first_published_at: "2026-10-01T10:00:00Z" },
    ...fields,
  }) as unknown as ListedRow;
const rows = (count: number) => Array.from({ length: count }, (_, n) => row(n));
const taxonomy = { authors: {}, categories: {}, tags: {} };
const list = (items: ListedRow[], page?: string) => postList(items, taxonomy, (key) => key, page ? { page } : {});
const metadata = (items: ListedRow[], page?: string, description = "Streams.") =>
  postListMetadata(
    { title: "Sam", description, path: "/authors/sam" },
    list(items, page)!,
    (path) => `https://streamwizard.org${path}`,
  );

describe("postList", () => {
  it("has every post once, in the order it got them, across its pages", () => {
    const items = rows(INDEX_PAGE_SIZE + 5);
    const pages = [list(items)!, list(items, "2")!];
    expect(pages.map((page) => page.cards.length)).toEqual([INDEX_PAGE_SIZE, 5]);
    expect(pages.flatMap((page) => page.cards.map((card) => card.id))).toEqual(items.map((item) => item.content_id));
  });

  it("is null for a page that isn't there, but has a first page without posts", () => {
    for (const page of ["2", "0", "x"]) expect(list(rows(3), page)).toBeNull();
    expect(list([])).toEqual({ page: 1, pageCount: 1, cards: [], listable: false });
  });
});

describe("postListMetadata", () => {
  it("gives every page its own title and canonical", () => {
    const items = rows(INDEX_PAGE_SIZE + 1);
    expect(metadata(items)).toEqual({
      title: "Sam",
      description: "Streams.",
      alternates: { canonical: "https://streamwizard.org/authors/sam" },
    });
    expect(metadata(items, "2")).toMatchObject({
      title: "Sam, page 2",
      alternates: { canonical: "https://streamwizard.org/authors/sam?page=2" },
    });
  });

  it("shortens a long description", () => {
    expect(metadata(rows(1), undefined, "word ".repeat(120)).description?.length).toBeLessThanOrEqual(156);
  });

  it("stays out of search without a post search engines may list", () => {
    const out = { index: false, follow: true };
    expect(metadata([]).robots).toEqual(out);
    expect(metadata([row(1, { noindex: true }), row(2, { canonical_url: "https://example.com" })]).robots).toEqual(out);
    expect(metadata([row(1, { noindex: true }), row(2)]).robots).toBeUndefined();
  });
});

describe("shortDescription", () => {
  it("is one line, cut after a word", () => {
    expect(shortDescription(" Two\n\nlines. ")).toBe("Two lines.");
    const long = shortDescription("Overlays, alerts and a very long story. ".repeat(20));
    expect(long.length).toBeLessThanOrEqual(156);
    expect(long).toMatch(/\w…$/);
    expect(shortDescription("a".repeat(600))).toBe(`${"a".repeat(155)}…`);
  });
});
