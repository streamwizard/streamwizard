import { describe, expect, it } from "bun:test";
import { asContentType, cmsTags, isCmsTag, parseFootprint, tagsForChange, type PublicFootprint } from "./tags";

const POST = "11111111-1111-4111-8111-111111111111";
const CAT_A = "22222222-2222-4222-8222-222222222222";
const CAT_B = "33333333-3333-4333-8333-333333333333";
const TAG_A = "44444444-4444-4444-8444-444444444444";
const AUTHOR = "55555555-5555-4555-8555-555555555555";

const published: PublicFootprint = {
  id: POST,
  type: "guide",
  categoryIds: [CAT_A],
  tagIds: [TAG_A],
  authorIds: [AUTHOR],
};

describe("isCmsTag", () => {
  it("accepts every tag the builders produce", () => {
    for (const tag of [
      cmsTags.all,
      cmsTags.content(POST),
      cmsTags.list("blog"),
      cmsTags.list("guide"),
      cmsTags.list("challenge"),
      cmsTags.listAll,
      cmsTags.category(CAT_A),
      cmsTags.tag(TAG_A),
      cmsTags.author(AUTHOR),
      cmsTags.taxonomy,
      cmsTags.sitemap,
      cmsTags.workflows,
      cmsTags.challengeReleases,
      cmsTags.comments(POST),
    ]) {
      expect(isCmsTag(tag)).toBe(true);
    }
  });

  it.each([
    "",
    "cms:",
    "cms:content:abc",
    "cms:list:news",
    "showcase-clips",
    `cms:content:${POST}:x`,
    `x-cms:content:${POST}`,
  ])("rejects %p", (tag) => {
    expect(isCmsTag(tag)).toBe(false);
  });
});

describe("tagsForChange", () => {
  it("touches nothing for a draft that stays a draft", () => {
    expect(tagsForChange(null, null)).toEqual([]);
  });

  it("refreshes the post, its lists, taxonomy pages and the sitemap on publish", () => {
    expect(tagsForChange(null, published).sort()).toEqual(
      [
        cmsTags.listAll,
        cmsTags.sitemap,
        cmsTags.content(POST),
        cmsTags.list("guide"),
        cmsTags.category(CAT_A),
        cmsTags.tag(TAG_A),
        cmsTags.author(AUTHOR),
      ].sort(),
    );
  });

  it("refreshes the same pages when the post leaves the site", () => {
    expect(tagsForChange(published, null).sort()).toEqual(tagsForChange(null, published).sort());
  });

  it("refreshes both the old and the new category when a post moves", () => {
    const tags = tagsForChange(published, { ...published, categoryIds: [CAT_B], tagIds: [] });
    expect(tags).toContain(cmsTags.category(CAT_A));
    expect(tags).toContain(cmsTags.category(CAT_B));
    expect(tags).toContain(cmsTags.tag(TAG_A));
  });

  it("never repeats a tag and only returns valid ones", () => {
    const tags = tagsForChange(published, published);
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags.every(isCmsTag)).toBe(true);
  });
});

describe("parseFootprint", () => {
  it("maps the snake_case shape", () => {
    expect(parseFootprint({ id: "a", type: "guide", category_ids: ["c"], tag_ids: null, author_ids: ["x"] })).toEqual({
      id: "a",
      type: "guide",
      categoryIds: ["c"],
      tagIds: [],
      authorIds: ["x"],
    });
  });

  it("takes the slug along when there is one", () => {
    expect(parseFootprint({ id: "a", type: "blog", slug: "hello" })?.slug).toBe("hello");
    expect(parseFootprint({ id: "a", type: "blog", slug: 3 })?.slug).toBeUndefined();
  });

  it("knows whether search engines may list it, when the database says so", () => {
    expect(parseFootprint({ id: "a", type: "blog", noindex: true })?.noindex).toBe(true);
    expect(parseFootprint({ id: "a", type: "blog", noindex: false })?.noindex).toBe(false);
    expect(parseFootprint({ id: "a", type: "blog" })?.noindex).toBeUndefined();
  });

  it("is null for nothing or junk", () => {
    expect(parseFootprint(null)).toBeNull();
    expect(parseFootprint({ id: "a", type: "news" })).toBeNull();
  });

  it("accepts challenges", () => {
    expect(parseFootprint({ id: "a", type: "challenge", category_ids: null, tag_ids: null, author_ids: null })?.type).toBe(
      "challenge",
    );
  });
});

describe("asContentType", () => {
  it("keeps known types and reads anything else as a blog post", () => {
    expect(asContentType("challenge")).toBe("challenge");
    expect(asContentType("guide")).toBe("guide");
    expect(asContentType("news")).toBe("blog");
    expect(asContentType(null)).toBe("blog");
  });
});
