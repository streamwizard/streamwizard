import { describe, expect, it } from "bun:test";
import { linkablePosts } from "./linkable-posts";

const post = (id: string, slug: string, liveAt: string | null = null) => ({
  id,
  type: "guide" as const,
  title: ` Post ${id} `,
  slug,
  published: liveAt ? { slug: liveAt } : null,
});
const paths = (options: ReturnType<typeof post>[]) => linkablePosts("me", options).map((item) => item.path);

describe("linkablePosts", () => {
  it("offers a live post at its live address, whatever its draft has", () => {
    expect(linkablePosts("me", [post("a", "new-name", "old-name")])).toEqual([
      { id: "a", title: "Post a", path: "/guides/old-name", type: "guide", live: true },
    ]);
    expect(paths([post("a", "half-", "old-name")])).toEqual(["/guides/old-name"]);
  });

  it("offers drafts with a real slug, and not the post itself", () => {
    expect(paths([post("me", "mine"), post("a", "set-up-obs")])).toEqual(["/guides/set-up-obs"]);
    expect(paths([post("a", "untitled-1a2b3c4d"), post("b", "half-"), { ...post("c", "no-title"), title: " " }])).toEqual([]);
  });

  it("leaves out a draft with the address of a live post", () => {
    expect(linkablePosts("me", [post("a", "obs"), post("b", "obs", "obs")]).map((item) => item.title)).toEqual(["Post b"]);
  });
});
