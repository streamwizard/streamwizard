import { describe, expect, it } from "bun:test";
import { authorPath, categoryPath, contentIndexPath, contentPath, isContentPath, pathsForChange } from "./paths";

describe("contentPath", () => {
  it("puts blog posts under /blog and guides under /guides", () => {
    expect(contentPath("blog", "launch-week")).toBe("/blog/launch-week");
    expect(contentPath("guide", "set-up-alerts")).toBe("/guides/set-up-alerts");
    expect(contentIndexPath("guide")).toBe("/guides");
    expect(contentPath("challenge", "random-letter-blocks")).toBe("/minecraft-challenges/random-letter-blocks");
  });

  it("never lets a slug break out of its segment", () => {
    expect(contentPath("blog", "../admin")).toBe("/blog/..%2Fadmin");
    expect(authorPath("../admin")).toBe("/authors/..%2Fadmin");
  });

  it("gives a category one page for every type", () => {
    expect(categoryPath("obs")).toBe("/categories/obs");
    expect(categoryPath("../admin")).toBe("/categories/..%2Fadmin");
  });
});

describe("isContentPath", () => {
  it("accepts the indexes and posts under them", () => {
    expect(isContentPath("/blog")).toBe(true);
    expect(isContentPath("/guides/set-up-alerts")).toBe(true);
    expect(isContentPath("/minecraft-challenges")).toBe(true);
    expect(isContentPath("/minecraft-challenges/random-letter-blocks")).toBe(true);
  });

  it("refuses everything else", () => {
    for (const path of [
      "/",
      "/pricing",
      "/blog/",
      "/blog/a/b",
      "/blog/Bad_Slug",
      "https://x.com/blog",
      "/guides/../admin",
    ]) {
      expect(isContentPath(path)).toBe(false);
    }
  });
});

describe("pathsForChange", () => {
  const side = (slug?: string, noindex?: boolean) => ({
    id: "a",
    type: "guide" as const,
    categoryIds: [],
    tagIds: [],
    authorIds: [],
    slug,
    noindex,
  });

  it("has both addresses after a move, and the index", () => {
    expect(pathsForChange(side("old"), side("new"))).toEqual(["/guides/old", "/guides", "/guides/new"]);
    expect(pathsForChange(side("old"), null)).toEqual(["/guides/old", "/guides"]);
    expect(pathsForChange(null, side())).toEqual([]);
    expect(pathsForChange(null, null)).toEqual([]);
  });

  it("leaves out a post marked noindex, whether it goes on, changes or comes off", () => {
    expect(pathsForChange(null, side("quiet", true))).toEqual([]);
    expect(pathsForChange(side("quiet", true), side("still-quiet", true))).toEqual([]);
    expect(pathsForChange(side("quiet", true), null)).toEqual([]);
  });

  it("has the address of a post that gets the mark or loses it", () => {
    expect(pathsForChange(side("post", false), side("post", true))).toEqual(["/guides/post", "/guides"]);
    expect(pathsForChange(side("post", true), side("post", false))).toEqual(["/guides/post", "/guides"]);
  });
});
