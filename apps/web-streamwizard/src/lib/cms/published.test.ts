import { describe, expect, it } from "bun:test";
import { articleBreadcrumbSchema, articleMeta, articleSchema } from "./article-schema";
import { inOrder, relatedByTopic, toArticle, toCard, type PublicTaxonomy, type PublishedRow } from "./published";

const COVER = "11111111-1111-4111-8111-111111111111";
const OG = "22222222-2222-4222-8222-222222222222";
const AUTHOR = "33333333-3333-4333-8333-333333333333";
const CATEGORY = "44444444-4444-4444-8444-444444444444";
const OTHER_CATEGORY = "55555555-5555-4555-8555-555555555555";
const TAG = "66666666-6666-4666-8666-666666666666";

const absoluteUrl = (path: string) => new URL(path, "https://streamwizard.org").toString();
const imageUrl = (key: string) => `https://cdn.example/${key}`;

const taxonomy: PublicTaxonomy = {
  authors: {
    [AUTHOR]: {
      id: AUTHOR,
      slug: "jochem",
      name: "Jochem",
      roleTitle: "Founder",
      avatarKey: "cms/avatar.png",
      profile: {
        bio: "Builds things.",
        links: [{ key: "twitch", label: "Twitch", url: "https://twitch.tv/jochemwhite" }],
      },
    },
  },
  categories: {
    [CATEGORY]: { slug: "overlays", name: "Overlays", description: "Only on its own page." },
    [OTHER_CATEGORY]: { slug: "obs", name: "OBS" },
  },
  tags: { [TAG]: { slug: "alerts", name: "Alerts" } },
};

function row(overrides: Partial<PublishedRow> = {}): PublishedRow {
  return {
    content_id: "77777777-7777-4777-8777-777777777777",
    type: "guide",
    slug: "set-up-alerts",
    title: "Set up alerts",
    excerpt: "Add an alert box to OBS in five minutes.",
    summary: "Add the alert box widget, copy its URL into OBS, done.",
    cover: { asset_id: COVER },
    og_image: null,
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
    sections: [{ id: "s1", title: "Add the widget", anchor: "add-the-widget", body: { type: "doc", content: [] } }],
    assets: {
      [COVER]: {
        key: "cms/cover.png",
        width: 1600,
        height: 900,
        mime_type: "image/png",
        alt: "The alert box",
        decorative: false,
      },
      [OG]: { key: "cms/og.jpg", width: 1200, height: 630, mime_type: "image/jpeg", alt: "", decorative: true },
    },
    word_count: 420,
    reading_time_minutes: 3,
    seo_title: null,
    seo_description: null,
    canonical_url: null,
    noindex: false,
    difficulty: "beginner",
    estimated_minutes: 10,
    prerequisites: [{ text: "OBS installed" }],
    author_ids: [AUTHOR],
    category_ids: [OTHER_CATEGORY, CATEGORY],
    tag_ids: [TAG],
    related_ids: [],
    primary_category_id: CATEGORY,
    is_featured: false,
    pinned_rank: null,
    first_published_at: "2026-10-01T10:00:00.000Z",
    content_updated_at: "2026-10-05T10:00:00.000Z",
    ...overrides,
  };
}

describe("toArticle", () => {
  it("resolves the cover, authors and taxonomy, primary category first", () => {
    const article = toArticle(row(), taxonomy, imageUrl);
    expect(article.cover).toEqual({
      src: "https://cdn.example/cms/cover.png",
      width: 1600,
      height: 900,
      alt: "The alert box",
      position: "50% 50%",
    });
    expect(article.authors).toEqual([
      {
        name: "Jochem",
        roleTitle: "Founder",
        avatarUrl: "https://cdn.example/cms/avatar.png",
        path: "/authors/jochem",
      },
    ]);
    expect(article.categories).toEqual([
      { slug: "overlays", name: "Overlays" },
      { slug: "obs", name: "OBS" },
    ]);
    expect(article.tags).toEqual(["Alerts"]);
    expect(article.prerequisites).toEqual(["OBS installed"]);
    expect(article.sections.map((section) => section.title)).toEqual(["Add the widget"]);
    expect(article.difficulty).toBe("beginner");
  });

  it("drops guide-only fields from blog posts and skips a cover that wasn't published", () => {
    const article = toArticle(row({ type: "blog", cover: { asset_id: "missing" } }), taxonomy, imageUrl);
    expect(article.cover).toBeNull();
    expect(article.sections).toEqual([]);
    expect(article.difficulty).toBeNull();
    expect(article.prerequisites).toEqual([]);
  });

  it("keeps the cover's focus point in view, and the middle of one without a point", () => {
    const { assets } = row();
    const cover = { ...(assets as Record<string, object>)[COVER], focus_x: 20, focus_y: 80 };
    expect(toArticle(row({ assets: { [COVER]: cover } }), taxonomy, imageUrl).cover?.position).toBe("20% 80%");
    expect(toCard(row(), taxonomy, imageUrl).cover?.position).toBe("50% 50%");
  });

  it("gives a decorative cover empty alt text", () => {
    const article = toArticle(row({ cover: { asset_id: OG } }), taxonomy, imageUrl);
    expect(article.cover?.alt).toBe("");
  });
});

describe("toCard", () => {
  it("links to the post and names its primary category", () => {
    const card = toCard(row(), taxonomy, imageUrl);
    expect(card.path).toBe("/guides/set-up-alerts");
    expect(card.category).toEqual({ slug: "overlays", name: "Overlays" });
    expect(card.categories.map((term) => term.slug)).toEqual(["overlays", "obs"]);
    expect(card.tags).toEqual([{ slug: "alerts", name: "Alerts" }]);
    expect(card.prerequisiteCount).toBe(1);
    expect(card.authors).toEqual(["Jochem"]);
  });

  it("names the only category when no primary one was stored", () => {
    const card = toCard(row({ primary_category_id: null, category_ids: [CATEGORY] }), taxonomy, imageUrl);
    expect(card.category).toEqual({ slug: "overlays", name: "Overlays" });
  });

  it("names the category the article leads with when several have no primary one", () => {
    const post = row({ primary_category_id: null });
    expect(toCard(post, taxonomy, imageUrl).category?.name).toBe("OBS");
    expect(toArticle(post, taxonomy, imageUrl).categories[0]?.name).toBe("OBS");
  });

  it("names no category for a post without any", () => {
    expect(toCard(row({ primary_category_id: null, category_ids: [] }), taxonomy, imageUrl).category).toBeNull();
  });
});

describe("inOrder", () => {
  it("keeps the hand-picked order and skips posts that aren't live", () => {
    expect(inOrder(["b", "x", "a"], [{ id: "a" }, { id: "b" }]).map((item) => item.id)).toEqual(["b", "a"]);
  });
});

describe("relatedByTopic", () => {
  const post = (
    id: string,
    fields: { type?: string; primary?: string | null; categories?: string[]; tags?: string[]; at?: string } = {},
  ) => ({
    content_id: id,
    type: fields.type ?? "guide",
    primary_category_id: fields.primary ?? null,
    category_ids: fields.categories ?? [],
    tag_ids: fields.tags ?? [],
    first_published_at: fields.at ?? "2026-10-01T00:00:00Z",
  });
  const self = post("self", { primary: CATEGORY, categories: [CATEGORY], tags: [TAG] });

  it("ranks the same primary category over a shared tag, and drops posts with nothing in common", () => {
    const ranked = relatedByTopic(self, [
      post("tag-only", { tags: [TAG] }),
      post("unrelated", { primary: OTHER_CATEGORY, categories: [OTHER_CATEGORY] }),
      post("same-category", { primary: CATEGORY, categories: [CATEGORY] }),
    ]);
    expect(ranked.map((row) => row.content_id)).toEqual(["same-category", "tag-only"]);
  });

  it("counts the only category as the primary one when none was stored", () => {
    const ranked = relatedByTopic({ ...self, primary_category_id: null }, [
      post("tag-only", { tags: [TAG] }),
      post("same-category", { categories: [CATEGORY] }),
    ]);
    expect(ranked.map((row) => row.content_id)).toEqual(["same-category", "tag-only"]);
  });

  it("skips the post itself and the hand-picked ones", () => {
    const ranked = relatedByTopic(
      self,
      [self, post("picked", { tags: [TAG] }), post("other", { tags: [TAG] })],
      ["picked"],
    );
    expect(ranked.map((row) => row.content_id)).toEqual(["other"]);
  });

  it("breaks ties by type, then by the newest", () => {
    const ranked = relatedByTopic(self, [
      post("blog", { type: "blog", tags: [TAG], at: "2026-10-20T00:00:00Z" }),
      post("old-guide", { tags: [TAG], at: "2026-09-01T00:00:00Z" }),
      post("new-guide", { tags: [TAG], at: "2026-10-10T00:00:00Z" }),
    ]);
    expect(ranked.map((row) => row.content_id)).toEqual(["new-guide", "old-guide", "blog"]);
  });
});

describe("challenges", () => {
  const challengeRow = () =>
    row({
      type: "challenge",
      slug: "random-letter-blocks",
      title: "Minecraft, but every block is a letter",
      sections: [],
      difficulty: null,
      challenge: {
        release_slug: "random-letter-blocks",
        loader: "paper",
        minecraft_version: "26.4.1",
        links: { hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks" },
      },
    });

  it("maps the challenge fields of a body without a download block", () => {
    const article = toArticle(challengeRow(), taxonomy, imageUrl);
    expect(article.type).toBe("challenge");
    expect(article.difficulty).toBeNull();
    expect(article.challenge).toMatchObject({
      releaseSlug: "random-letter-blocks",
      loader: "paper",
      minecraftVersion: "26.4.1",
      links: [{ kind: "hangar", label: "Hangar", url: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks" }],
    });
  });

  it("takes the page's challenge data from the body's download block", () => {
    const body = {
      type: "doc",
      content: [{ type: "challengeDownload", attrs: { releaseSlug: "sky-only", loader: "fabric", links: {} } }],
    };
    expect(toArticle({ ...challengeRow(), body }, taxonomy, imageUrl).challenge).toEqual({
      releaseSlug: "sky-only",
      loader: "fabric",
      minecraftVersion: "",
      links: [],
    });
    // Cards keep reading the published column.
    expect(toCard(challengeRow(), taxonomy, imageUrl).challenge?.releaseSlug).toBe("random-letter-blocks");
  });

  it("gives a challenge without fields the defaults, and posts no challenge at all", () => {
    expect(toArticle(row({ type: "challenge", challenge: null }), taxonomy, imageUrl).challenge).toMatchObject({
      loader: "paper",
      minecraftVersion: "",
      links: [],
    });
    expect(toArticle(row(), taxonomy, imageUrl).challenge).toBeNull();
    expect(toCard(row(), taxonomy, imageUrl).challenge).toBeNull();
  });

  it("links the card under /minecraft-challenges with its loader and version", () => {
    const card = toCard(challengeRow(), taxonomy, imageUrl);
    expect(card.path).toBe("/minecraft-challenges/random-letter-blocks");
    expect(card.challenge).toEqual({
      releaseSlug: "random-letter-blocks",
      loader: "paper",
      minecraftVersion: "26.4.1",
    });
  });

  it("puts the challenge under Minecraft challenges in the breadcrumbs", () => {
    const crumbs = articleBreadcrumbSchema(challengeRow(), absoluteUrl) as {
      itemListElement: { name: string; item: string }[];
    };
    expect(crumbs.itemListElement[1]).toMatchObject({
      name: "Minecraft challenges",
      item: "https://streamwizard.org/minecraft-challenges",
    });
  });
});

describe("articleMeta", () => {
  it("falls back from the SEO fields to the title and excerpt", () => {
    expect(articleMeta(row(), absoluteUrl)).toMatchObject({
      title: "Set up alerts",
      description: "Add an alert box to OBS in five minutes.",
      canonical: "https://streamwizard.org/guides/set-up-alerts",
    });
    expect(
      articleMeta(row({ seo_title: "Alerts in OBS", canonical_url: "https://example.com/original" }), absoluteUrl),
    ).toMatchObject({ title: "Alerts in OBS", canonical: "https://example.com/original" });
  });
});

describe("articleSchema", () => {
  it("describes a guide as a TechArticle led by its summary", () => {
    const schema = articleSchema(row({ og_image: { asset_id: OG } }), taxonomy, { absoluteUrl, imageUrl });
    expect(schema).toMatchObject({
      "@type": "TechArticle",
      "@id": "https://streamwizard.org/guides/set-up-alerts#article",
      description: "Add the alert box widget, copy its URL into OBS, done.",
      image: ["https://cdn.example/cms/og.jpg"],
      author: [
        {
          "@type": "Person",
          "@id": "https://streamwizard.org/authors/jochem#person",
          url: "https://streamwizard.org/authors/jochem",
          name: "Jochem",
          sameAs: ["https://twitch.tv/jochemwhite"],
        },
      ],
      articleSection: "Overlays",
      keywords: "Alerts",
      proficiencyLevel: "Beginner",
      timeRequired: "PT10M",
      datePublished: "2026-10-01T10:00:00.000Z",
      dateModified: "2026-10-05T10:00:00.000Z",
    });
  });

  it("describes a blog post as a BlogPosting without guide fields", () => {
    const schema = articleSchema(row({ type: "blog", slug: "launch" }), taxonomy, { absoluteUrl, imageUrl });
    expect(schema["@type"]).toBe("BlogPosting");
    expect(schema.proficiencyLevel).toBeUndefined();
    expect(schema.timeRequired).toBeUndefined();
    expect(schema.image).toEqual(["https://cdn.example/cms/cover.png"]);
  });

  it("builds Home, section, post breadcrumbs", () => {
    const crumbs = articleBreadcrumbSchema(row({ type: "blog", slug: "launch", title: "Launch" }), absoluteUrl);
    expect((crumbs.itemListElement as { item: string }[]).map((item) => item.item)).toEqual([
      "https://streamwizard.org/",
      "https://streamwizard.org/blog",
      "https://streamwizard.org/blog/launch",
    ]);
  });
});
