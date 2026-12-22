import { describe, expect, test } from "bun:test";
import { emptyDraft, LIMITS, type ContentDraft } from "@/lib/cms/draft";
import { overLimitAfter, plainFields, replaceInPlainFields } from "./replace-limits";

const swap = (find: string, replacement: string) => (text: string) => text.replaceAll(find, replacement);

describe("overLimitAfter", () => {
  test("names every field the replacement makes too long, with its new length", () => {
    const fields = [
      { field: "title", label: "Title", value: "a banana" },
      { field: "sectionTitle", label: "Section 12 title", value: "a" },
      { field: "prerequisites", label: "Prerequisite 1", value: "none here" },
    ] as const;
    expect(overLimitAfter([...fields], swap("a", "x".repeat(201)))).toEqual([
      { label: "Title", length: 808, max: 200 },
      { label: "Section 12 title", length: 201, max: 200 },
    ]);
  });

  test("allows a field that just fits, and one that only gets shorter", () => {
    const title = (value: string) => [{ field: "title" as const, label: "Title", value }];
    expect(overLimitAfter(title("a"), swap("a", "x".repeat(200)))).toEqual([]);
    expect(overLimitAfter(title("ab".repeat(150)), swap("ab", "c"))).toEqual([]);
    expect(overLimitAfter(title("ab".repeat(250)), swap("ab", "c"))).toEqual([]);
  });

  test("goes by the limit of the field itself", () => {
    const draft: ContentDraft = { ...emptyDraft(), prerequisites: ["OBS"] };
    const over = overLimitAfter(plainFields(draft, true), () => "x".repeat(500));
    expect(over.map(({ label, max }) => [label, max])).toEqual([
      ["Title", LIMITS.title],
      ["Summary", LIMITS.summary],
      ["Excerpt", LIMITS.excerpt],
      ["SEO title", LIMITS.seoTitle],
      ["Meta description", LIMITS.seoDescription],
      ["Prerequisite 1", LIMITS.prerequisite],
    ]);
  });
});

test("replacing reaches exactly the fields it counted in", () => {
  const section = { id: "1", title: "a", anchor: null, body: { type: "doc" as const, content: [] } };
  const draft: ContentDraft = {
    ...emptyDraft(),
    ...{ title: "a", summary: "a", excerpt: "a", seoTitle: "a", seoDescription: "a", slug: "a", canonicalUrl: "a" },
    ...{ sections: [section], prerequisites: ["a", "a"] },
  };
  const replaced = replaceInPlainFields(draft, swap("a", "b"));
  expect(plainFields(replaced, true).map(({ value }) => value)).toEqual(Array(8).fill("b"));
  expect(JSON.stringify(replaced).match(/"b"/g)).toHaveLength(8);
  expect(plainFields(replaced, false)).toHaveLength(5);
});
