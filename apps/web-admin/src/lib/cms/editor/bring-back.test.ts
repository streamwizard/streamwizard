import { describe, expect, test } from "bun:test";
import { deriveDraft, emptyDoc, emptyDraft, type ContentDraft, type DraftSection } from "@/lib/cms/draft";
import { bringBack, fieldPart, sectionPart, type Part } from "@/lib/cms/editor/bring-back";

const section = (id: string, title = id): DraftSection => ({ id, title, anchor: `link-${id}`, body: emptyDoc() });
const guide = (...sections: DraftSection[]): ContentDraft => ({ ...emptyDraft(), title: "Now", sections });
const ids = (draft: ContentDraft) => draft.sections.map((one) => one.id).join("");
const [A, B, C, D] = ["a", "b", "c", "d"].map((id) => section(id)) as [
  DraftSection,
  DraftSection,
  DraftSection,
  DraftSection,
];
/** What Undo does right after it. */
const undone = (draft: ContentDraft, part: Part) => {
  const back = bringBack(draft, part);
  return bringBack(back.draft, back.undo).draft;
};

describe("a field or setting", () => {
  test("only that one changes, and Undo puts it back", () => {
    const version = { ...emptyDraft(), title: "Old", slug: "old", noindex: true };
    const now = { ...emptyDraft(), title: "New", slug: "new" };
    const part = fieldPart(version, "title");
    expect(bringBack(now, part).draft).toEqual({ ...now, title: "Old" });
    expect(undone(now, part)).toEqual(now);
  });

  test("an empty one comes back empty", () => {
    const now = { ...emptyDraft(), coverAssetId: "cover", summary: "Now" };
    expect(bringBack(now, fieldPart(emptyDraft(), "coverAssetId")).draft.coverAssetId).toBeNull();
    expect(bringBack(now, fieldPart(emptyDraft(), "summary")).draft.summary).toBe("");
  });

  test("a primary category takes its category along, or a save would pick another one", () => {
    const now = { ...emptyDraft(), categoryIds: ["x"], primaryCategoryId: "x" };
    const part = fieldPart({ ...now, primaryCategoryId: "y" }, "primaryCategoryId");
    const { draft } = bringBack(now, part);
    expect(draft.categoryIds).toEqual(["x", "y"]);
    expect(deriveDraft("blog", draft).fields.primary_category_id).toBe("y");
    expect(undone(now, part)).toEqual(now);
  });
});

describe("a section", () => {
  test("a deleted one returns in its old place, the same section with the same link", () => {
    const version = guide(A, B, C);
    const now = guide(A, D, C);
    const part = sectionPart(version, "b", false)!;
    const { draft, linkTaken } = bringBack(now, part);
    expect(ids(draft)).toBe("abdc");
    expect([draft.sections[1], linkTaken]).toEqual([B, false]);
    expect(undone(now, part)).toEqual(now);
  });

  test("its neighbours are gone too: after the last one that came before it", () => {
    const version = guide(A, B, C, D);
    expect(ids(bringBack(guide(A, D), sectionPart(version, "c", false)!).draft)).toBe("acd");
    expect(ids(bringBack(guide(D), sectionPart(version, "a", false)!).draft)).toBe("ad");
    expect(ids(bringBack(guide(), sectionPart(version, "b", false)!).draft)).toBe("b");
  });

  test("a changed one gets its title, link and text back where it is now", () => {
    const changed = { ...section("b", "Renamed"), anchor: "other" };
    const now = guide(A, D, changed, C);
    const part = sectionPart(guide(A, B, C), "b", false)!;
    expect(bringBack(now, part).draft).toEqual(guide(A, D, B, C));
    expect(undone(now, part)).toEqual(now);
  });

  test("one that was moved goes back to its place", () => {
    const now = guide(C, A, B);
    const part = sectionPart(guide(A, B, C), "c", true)!;
    expect(ids(bringBack(now, part).draft)).toBe("abc");
    expect(undone(now, part)).toEqual(now);
  });

  test("a link another section has now stays with that one", () => {
    const taken = { ...section("d"), anchor: B.anchor };
    const { draft, linkTaken } = bringBack(guide(A, taken), sectionPart(guide(A, B), "b", false)!);
    expect(linkTaken).toBe(true);
    expect(draft.sections.map((one) => one.anchor)).toEqual([A.anchor, null, B.anchor]);
    // Without a link of its own it gets one from its title when it is saved.
    const saved = deriveDraft("guide", draft).sections!.map((one) => one.anchor);
    expect(new Set(saved).size).toBe(3);
    expect(saved[2]).toBe("link-b");
  });

  test("a section the version doesn't have has nothing to bring back", () => {
    expect(sectionPart(guide(A), "b", false)).toBeNull();
  });
});
