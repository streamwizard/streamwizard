import { describe, expect, it } from "bun:test";
import { emptyDraft } from "@/lib/cms/draft";
import { leftOutMessages, leftOutSchema, withoutLeftOut } from "./left-out";

const draft = {
  ...emptyDraft(),
  tagIds: ["alerts", "obs"],
  categoryIds: ["guides", "news"],
  primaryCategoryId: "guides",
  coverAssetId: "cover",
  ogAssetId: "social",
};
const names = {
  authors: [],
  categories: [{ id: "guides", label: "Guides" }],
  tags: [{ id: "alerts", label: "Alerts" }],
  related: [],
};
const nothing = leftOutSchema.parse({});

describe("withoutLeftOut", () => {
  it("takes out what was deleted and leaves the rest", () => {
    const leftOut = leftOutSchema.parse({ tag_ids: ["alerts"], category_ids: ["guides"], image_ids: ["cover", "in-text"] });
    expect(withoutLeftOut(draft, leftOut)).toEqual({
      ...draft,
      tagIds: ["obs"],
      categoryIds: ["news"],
      primaryCategoryId: null,
      coverAssetId: null,
    });
  });

  it("gives the same draft back when nothing in it changes, so it isn't saved again", () => {
    expect(withoutLeftOut(draft, nothing)).toBe(draft);
    expect(withoutLeftOut(draft, leftOutSchema.parse({ image_ids: ["in-text"], tag_ids: ["other"] }))).toBe(draft);
  });
});

describe("leftOutMessages", () => {
  it("names what was deleted", () => {
    const leftOut = leftOutSchema.parse({ tag_ids: ["alerts"], category_ids: ["guides"], related_ids: ["x"] });
    expect(leftOutMessages(draft, leftOut, names, new Set())).toEqual([
      "The category Guides was deleted, so it's off this post.",
      "The tag Alerts was deleted, so it's off this post.",
      "A related post was deleted, so it's off this post.",
    ]);
    expect(leftOutMessages(draft, nothing, names, new Set())).toEqual([]);
  });

  it("mentions an image in the text once, a cover every time", () => {
    const told = new Set<string>();
    const leftOut = leftOutSchema.parse({ image_ids: ["cover", "in-text"] });
    const cover = "The cover image was deleted, so it's off this post. Pick another one.";
    expect(leftOutMessages(draft, leftOut, names, told)).toEqual([
      cover,
      "An image in the text was deleted. Replace it or take it out before you publish.",
    ]);
    expect(leftOutMessages(draft, leftOut, names, told)).toEqual([cover]);
  });
});
