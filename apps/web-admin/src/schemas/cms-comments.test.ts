import { expect, test } from "bun:test";
import { commentQuoteSchema, storedQuote } from "./cms-comments";

const QUOTE = { text: "Open OBS.", before: "First. ", after: " Then", count: 2, cut: false };
const accepts = (change: object) => commentQuoteSchema.safeParse({ ...QUOTE, ...change }).success;

test("a quote has the limits the database has", () => {
  expect(accepts({})).toBe(true);
  expect(accepts({ text: "é".repeat(300) })).toBe(true);
  expect(accepts({ text: "é".repeat(301) })).toBe(false);
  expect(accepts({ text: " \n " })).toBe(false);
  expect(accepts({ before: "x".repeat(41) })).toBe(false);
  expect(accepts({ after: undefined })).toBe(false);
  expect(accepts({ count: 0 })).toBe(false);
});

test("what comes back is what was stored, and a place nobody can read costs only the place", () => {
  const { text, ...place } = QUOTE;
  expect(storedQuote(text, place)).toEqual(QUOTE);
  expect(storedQuote(null, null)).toBeNull();
  for (const broken of [null, [], { before: 5 }])
    expect(storedQuote(text, broken)).toEqual({ text, before: "", after: "", count: 1, cut: false });
});
