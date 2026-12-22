import { expect, test } from "bun:test";
import { fieldInSentence } from "./fields";

test("a field's name in a sentence loses its capital, but not an abbreviation", () => {
  expect((["title", "seoTitle", "seoDescription"] as const).map(fieldInSentence)).toEqual([
    "the title",
    "the SEO title",
    "the meta description",
  ]);
});
