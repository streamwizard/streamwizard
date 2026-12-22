import { describe, expect, test } from "bun:test";
import { breaksLinks, linkingPostHint, linkingPosts, takeDownNotes, type LinkedFrom, type LinkingPost } from "./linked-from";

const row = (id: string, live_link: boolean, draft_link: boolean) => ({
  content_id: id,
  type: "guide" as const,
  title: id,
  status: "published" as const,
  live_link,
  draft_link,
});
const posts = (...places: LinkingPost["place"][]): LinkingPost[] =>
  places.map((place, index) => ({ id: String(index), type: "blog", title: `Post ${index}`, status: "published", place }));
const linked = (over: Partial<LinkedFrom>): LinkedFrom => ({ live: true, posts: [], pinned: [], ...over });

describe("linkingPosts", () => {
  test("puts links on the site first, then drafts, then Related", () => {
    const rows = [row("related", false, false), row("draft", false, true), row("both", true, true), row("live", true, false)];
    expect(linkingPosts(rows).map((post) => [post.title, post.place])).toEqual([
      ["both", "live"],
      ["live", "live"],
      ["draft", "draft"],
      ["related", "related"],
    ]);
    expect(linkingPosts([{ ...row("a", true, true), title: " " }])[0]!.title).toBe("Untitled guide");
  });

  test("says where the link is", () => {
    const post = posts("live")[0]!;
    expect(linkingPostHint(post)).toBe("Blog post, live");
    expect(linkingPostHint({ ...post, place: "draft" })).toBe("Blog post, in unpublished changes");
    expect(linkingPostHint({ ...post, place: "draft", status: "scheduled" })).toBe("Blog post, scheduled");
    expect(linkingPostHint({ ...post, place: "related" })).toBe("Blog post, under Related");
  });
});

describe("takeDownNotes", () => {
  test("counts the links that stop working", () => {
    expect(takeDownNotes(linked({ posts: posts("live", "live", "live") }))).toEqual([
      "3 live posts link to this one. Those links stop working.",
    ]);
    expect(takeDownNotes(linked({ posts: posts("live", "draft", "related") }))).toEqual([
      "1 live post links to this one. That link stops working.",
      "1 draft links to it.",
      "1 post has it under Related. It just drops out there.",
    ]);
    expect(takeDownNotes(linked({}))).toEqual([]);
  });

  test("mentions the pages that link to it by hand", () => {
    expect(takeDownNotes(linked({ pinned: ["the Cloud OBS page", "the docs"] }))).toEqual([
      "Linked by hand from the Cloud OBS page and the docs. Those links stop working until someone changes the code.",
    ]);
  });

  test("doesn't say links stop working for a post that isn't on the site", () => {
    const draft = linked({ live: false, posts: posts("live", "live", "related"), pinned: ["the docs"] });
    expect(takeDownNotes(draft)).toEqual(["2 live posts link to this one.", "1 post has it under Related."]);
    expect(breaksLinks(draft)).toBe(false);
  });

  test("only links on the site or on our own pages count as broken", () => {
    expect(breaksLinks(linked({ posts: posts("draft", "live") }))).toBe(true);
    expect(breaksLinks(linked({ pinned: ["the docs"] }))).toBe(true);
    expect(breaksLinks(linked({ posts: posts("draft", "related") }))).toBe(false);
  });
});
