import { describe, expect, test } from "bun:test";
import { LIMITS, draftSchema, emptyDraft } from "@/lib/cms/draft";
import { overLimitAfter } from "./replace-limits";

const swap = (find: string, replacement: string) => (text: string) => text.replaceAll(find, replacement);

describe("overLimitAfter", () => {
  test("names every field the replacement makes too long, with its new length", () => {
    const fields = [
      { label: "Title", value: "a banana" },
      { label: "Section 12 title", value: "a" },
      { label: "Prerequisite 1", value: "none here" },
    ];
    expect(overLimitAfter(fields, swap("a", "x".repeat(201)))).toEqual([
      { label: "Title", length: 808, max: 200 },
      { label: "Section 12 title", length: 201, max: 200 },
    ]);
  });

  test("allows a field that just fits, and one that only gets shorter", () => {
    expect(overLimitAfter([{ label: "Title", value: "a" }], swap("a", "x".repeat(200)))).toEqual([]);
    expect(overLimitAfter([{ label: "Title", value: "ab".repeat(150) }], swap("ab", "c"))).toEqual([]);
    expect(overLimitAfter([{ label: "Title", value: "ab".repeat(250) }], swap("ab", "c"))).toEqual([]);
  });

  test("agrees with what a save accepts", () => {
    const fields = { Title: "title", Summary: "summary", Excerpt: "excerpt", "SEO title": "seoTitle", "Meta description": "seoDescription" } as const;
    for (const [label, key] of Object.entries(fields)) {
      for (const length of [LIMITS[key], LIMITS[key] + 1]) {
        const over = overLimitAfter([{ label, value: "a" }], () => "x".repeat(length)).length > 0;
        expect(draftSchema.safeParse({ ...emptyDraft(), [key]: "x".repeat(length) }).success).toBe(!over);
      }
    }
  });
});
