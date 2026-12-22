import { afterAll, describe, expect, it, mock } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PublishedCardRow } from "@/lib/cms/published";
import { ContentPagination } from "./content-pagination";

const row = (n: number) =>
  ({
    content_id: `id-${n}`,
    type: "blog",
    slug: `post-${n}`,
    title: `Post ${n}`,
    author_ids: [],
    category_ids: [],
    tag_ids: [],
    first_published_at: "2026-10-01T10:00:00.000Z",
  }) as unknown as PublishedCardRow;

// The cached reads are the only edge: 130 posts, so the featured one plus 60, 60 and 9.
const real = { ...(await import("@/lib/cms/public")) };
mock.module("@/lib/cms/public", () => ({
  ...real,
  listPublishedPosts: async () => Array.from({ length: 130 }, (_, n) => row(n)),
  getPublicTaxonomy: async () => ({ authors: {}, categories: {}, tags: {} }),
}));
// Other test files read the real ones.
afterAll(() => void mock.module("@/lib/cms/public", () => real));
const { ContentIndex, contentIndexMetadata } = await import("./content-index");

const canonical = async (params: Record<string, string>) =>
  String((await contentIndexMetadata("blog", params)).alternates?.canonical).replace(/^https?:\/\/[^/]+/, "");

describe("ContentIndex", () => {
  it("is a 404 for a page that doesn't exist, before anything renders", async () => {
    for (const page of ["4", "0", "abc"]) {
      await expect(ContentIndex({ type: "blog", searchParams: { page } })).rejects.toThrow("404");
    }
    // Page 2 of the index exists, page 2 of a search with ten results doesn't.
    await expect(ContentIndex({ type: "blog", searchParams: { page: "2", q: "Post 12" } })).rejects.toThrow("404");
  });

  it("renders the pages that do", async () => {
    for (const page of ["1", "2", "3"]) {
      expect(await ContentIndex({ type: "blog", searchParams: { page } })).toBeTruthy();
    }
  });
});

describe("contentIndexMetadata", () => {
  it("gives every page its own title and canonical", async () => {
    expect((await contentIndexMetadata("blog", { page: "2" })).title).toBe("Blog, page 2");
    expect(await canonical({ page: "2" })).toBe("/blog?page=2");
    expect((await contentIndexMetadata("blog", { page: "1" })).title).toBe("Blog");
    expect(await canonical({ page: "1" })).toBe("/blog");
    expect(await canonical({})).toBe("/blog");
  });

  it("keeps filtered pages out of search results", async () => {
    const metadata = await contentIndexMetadata("blog", { q: "Post", page: "2" });
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(await canonical({ q: "Post", page: "2" })).toBe("/blog");
  });

  it("doesn't name a page that isn't there", async () => {
    expect((await contentIndexMetadata("blog", { page: "4" })).title).toBe("Page not found");
  });
});

describe("ContentPagination", () => {
  const render = (page: number, pageCount: number) =>
    renderToStaticMarkup(
      <ContentPagination
        label="Blog pages"
        page={page}
        pageCount={pageCount}
        hrefFor={(number) => (number === 1 ? "/blog" : `/blog?page=${number}`)}
      />,
    );

  it("isn't there for a single page", () => {
    expect(render(1, 1)).toBe("");
  });

  it("links every neighbour with a plain href and marks the current page", () => {
    const html = render(2, 3);
    for (const href of ["/blog", "/blog?page=2", "/blog?page=3"]) expect(html).toContain(`href="${href}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(render(1, 3)).not.toContain("Previous");
    expect(render(3, 3)).not.toContain("Next");
  });
});
