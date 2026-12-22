import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AuthorWithPage } from "@/lib/cms/author-page";
import { toCard, type PublishedCardRow } from "@/lib/cms/published";
import { env } from "@/lib/env";
import { AuthorView } from "./author-view";
import { CategoryView } from "./category-view";
import { CmsArticle, type ArticleAuthor, type ArticleData } from "./cms-article";

const cdn = env.NEXT_PUBLIC_CDN_URL;
beforeAll(() => void Object.assign(env, { NEXT_PUBLIC_CDN_URL: "https://cdn.example" }));
afterAll(() => void Object.assign(env, { NEXT_PUBLIC_CDN_URL: cdn }));

const taxonomy = { authors: {}, categories: {}, tags: {} };
const card = toCard(
  {
    ...{ content_id: "1", type: "guide", slug: "set-up-alerts", title: "Set up alerts", author_ids: [], tag_ids: [] },
    ...{ category_ids: [], first_published_at: "2026-10-01T10:00:00Z" },
  } as unknown as PublishedCardRow,
  taxonomy,
  (key) => key,
);
const sam: AuthorWithPage = {
  ...{ id: "sam", slug: "sam", name: "Sam", roleTitle: "Editor", avatarKey: "cms/sam.png", avatarPosition: "20% 80%" },
  profile: { bio: "Line one.\nLine two.", links: [{ key: "website", label: "Website", url: "https://www.sam.example/a" }] },
};
const view = (author: AuthorWithPage, cards = [card]) =>
  renderToStaticMarkup(
    <AuthorView author={author} list={{ page: 1, pageCount: 1, cards, listable: true }} path="/authors/sam" />,
  );

describe("AuthorView", () => {
  it("shows the profile and links to the posts", () => {
    const html = view(sam);
    for (const part of ["Sam</h1>", "Editor", "Line one.\nLine two.", ">sam.example</a>", "cms%2Fsam.png", "object-position:20% 80%"])
      expect(html).toContain(part);
    expect(html).toContain('href="https://www.sam.example/a"');
    expect(html).toContain('href="/guides/set-up-alerts"');
  });

  it("does without a role, bio, picture, links or posts", () => {
    const html = view({ ...sam, roleTitle: null, avatarKey: null, profile: { bio: null, links: [] } }, []);
    expect(html).toContain("Nothing live right now.");
    expect(html).not.toContain("<img");
    expect(html).toContain(">S</span>");
  });

  it("shows a name with markup in it as text", () => {
    const html = view({ ...sam, name: '</h1><script>alert("x")</script>' });
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("CategoryView", () => {
  const category = (description: string | null, cards = [card]) =>
    renderToStaticMarkup(
      <CategoryView
        category={{ id: "obs", slug: "obs", name: "<b>OBS</b>", description }}
        list={{ page: 1, pageCount: 3, cards, listable: true }}
        path="/categories/obs"
      />,
    );

  it("shows what the category is about, its posts and its other pages", () => {
    const html = category("Scenes & sources.");
    expect(html).toContain("&lt;b&gt;OBS&lt;/b&gt;</h1>");
    expect(html).toContain("Scenes &amp; sources.");
    expect(html).toContain('href="/guides/set-up-alerts"');
    expect(html).toContain('href="/categories/obs?page=2"');
  });

  it("says so when nothing is live", () => {
    expect(category(null, [])).toContain("Nothing here right now.");
  });
});

describe("the byline of a post", () => {
  const article = (authors: ArticleAuthor[], categories: ArticleData["categories"] = []) =>
    renderToStaticMarkup(
      <CmsArticle
        data={
          {
            ...{ type: "blog", title: "Launch", authors, categories, tags: [], prerequisites: [], related: [] },
            ...{ sections: [], body: { type: "doc", content: [] }, challenge: null, readingMinutes: 1 },
          } as unknown as ArticleData
        }
        resolveImage={() => null}
        parentHost="localhost"
      />,
    );

  it("links to the author's page, and names a deleted one without a link", () => {
    const html = article([
      { name: "Sam", roleTitle: null, avatarUrl: null, path: "/authors/sam" },
      { name: "Alex", roleTitle: null, avatarUrl: null, path: null },
    ]);
    expect(html).toMatch(/<a [^>]*href="\/authors\/sam"[^>]*>Sam<\/a>, Alex<\/p>/);
    expect(html.match(/href="\/authors\//g)).toHaveLength(2);
  });

  it("links to the page of each category", () => {
    const html = article([], [
      { slug: "obs", name: "OBS" },
      { slug: "overlays", name: "Overlays" },
    ]);
    expect(html).toMatch(/<a [^>]*href="\/categories\/obs"[^>]*>OBS<\/a>, <a [^>]*href="\/categories\/overlays"[^>]*>Overlays<\/a>/);
  });
});
