import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AuthorWithPage } from "@/lib/cms/author-page";
import { toCard, type PublishedCardRow } from "@/lib/cms/published";
import { env } from "@/lib/env";
import { AuthorView } from "./author-view";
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
  ...{ id: "sam", slug: "sam", name: "Sam", roleTitle: "Editor", avatarKey: "cms/sam.png" },
  profile: { bio: "Line one.\nLine two.", links: [{ key: "website", label: "Website", url: "https://www.sam.example/a" }] },
};
const view = (author: AuthorWithPage, cards = [card]) =>
  renderToStaticMarkup(
    <AuthorView author={author} list={{ page: 1, pageCount: 1, cards, listable: true }} path="/authors/sam" />,
  );

describe("AuthorView", () => {
  it("shows the profile and links to the posts", () => {
    const html = view(sam);
    for (const part of ["Sam</h1>", "Editor", "Line one.\nLine two.", ">sam.example</a>", "cms%2Fsam.png"])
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

describe("the byline of a post", () => {
  const article = (authors: ArticleAuthor[]) =>
    renderToStaticMarkup(
      <CmsArticle
        data={
          {
            ...{ type: "blog", title: "Launch", authors, categories: [], tags: [], prerequisites: [], related: [] },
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
});
