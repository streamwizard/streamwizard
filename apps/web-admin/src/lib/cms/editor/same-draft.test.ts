import { describe, expect, test } from "bun:test";
import type { Doc } from "@repo/cms";
import { deriveDraft, emptyDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { isSameDraft } from "@/lib/cms/editor/same-draft";
import { CONTENT_TEMPLATES } from "@/lib/cms/editor/templates";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";

/** Postgres returns jsonb objects with their keys in another order. */
function reorder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reorder) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, part]) => [key, reorder(part)]),
  ) as T;
}

/** The draft as the editor gets it back after a save. */
function afterSaving(type: ContentType, draft: ContentDraft): ContentDraft {
  const { fields, sections } = deriveDraft(type, draft);
  return reorder({
    ...draft,
    title: fields.title as string,
    body: fields.body as Doc,
    primaryCategoryId: fields.primary_category_id as string | null,
    sections: (sections ?? []).map(({ id, title, anchor, body }) => ({ id, title, anchor, body })),
    categoryIds: [...draft.categoryIds].reverse(),
    tagIds: [...draft.tagIds].reverse(),
  });
}

describe("isSameDraft", () => {
  for (const { id, types, build } of CONTENT_TEMPLATES) {
    const type = types[0]!;
    test(`a saved copy equals the server: ${id}`, () => {
      const content = build();
      const copy: ContentDraft = {
        ...emptyDraft(),
        ...content,
        title: " Hello ",
        categoryIds: [A, B],
        tagIds: [A, B],
        sections: content.sections.map((section, index) => ({
          id: `cccccccc-0000-4000-8000-00000000000${index}`,
          anchor: null,
          ...section,
        })),
      };
      const server = afterSaving(type, copy);
      expect(isSameDraft(type, copy, server)).toBe(true);
      expect(isSameDraft(type, { ...copy, body: { type: "doc", content: [] }, summary: "Other" }, server)).toBe(false);
    });
  }

  test("a changed setting or credit is a difference", () => {
    const server = emptyDraft();
    for (const change of [{ noindex: true }, { authorIds: [A] }, { tagIds: [A] }, { categoryIds: [A] }, { slug: "x" }]) {
      expect(isSameDraft("blog", { ...server, ...change }, server)).toBe(false);
    }
    expect(isSameDraft("blog", { ...server, authorIds: [A, B] }, { ...server, authorIds: [B, A] })).toBe(false);
  });

  test("the id a save filled in for a link isn't a difference, another post is", () => {
    const linking = (postId?: string): ContentDraft => {
      const mark = { type: "link", attrs: { href: "/blog/a", ...(postId && { postId }) } };
      const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "this", marks: [mark] }] }] } as Doc;
      return { ...emptyDraft(), body, sections: [{ id: A, title: "Step", anchor: "step", body }] };
    };
    expect(isSameDraft("guide", linking(), linking(A))).toBe(true);
    expect(isSameDraft("guide", linking(A), linking())).toBe(true);
    expect(isSameDraft("guide", linking(A), linking(B))).toBe(false);
  });

  test("a copy with a block this version can't store is never the same", () => {
    const body = { type: "doc", content: [{ type: "fromLater", attrs: { text: "Mine" } }] } as Doc;
    expect(isSameDraft("blog", { ...emptyDraft(), body }, emptyDraft())).toBe(false);
  });
});
