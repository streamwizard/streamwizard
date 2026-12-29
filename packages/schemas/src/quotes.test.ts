import { expect, test } from "bun:test";
import { cleanQuote, QUOTE_LIMITS, quoteDay, QuoteTextSchema } from "./quotes";

test("a quote is one line, and only loses quotation marks around all of it", () => {
  expect(['  "I am  not lost" ', "“Oops”", "a\nb"].map(cleanQuote)).toEqual(["I am not lost", "Oops", "a b"]);
  expect(['"Hi" and "bye"', 'He said "no"', '"', '""'].map(cleanQuote)).toEqual(['"Hi" and "bye"', 'He said "no"', '"', '""']);
});

test("an empty or too long one is refused", () => {
  expect(QuoteTextSchema.safeParse("   ").success).toBe(false);
  expect(QuoteTextSchema.safeParse("x".repeat(QUOTE_LIMITS.text)).success).toBe(true);
  expect(QuoteTextSchema.safeParse("x".repeat(QUOTE_LIMITS.text + 1)).success).toBe(false);
});

test("a day stays that day", () => {
  expect(quoteDay("2026-12-29")).toBe("29 Dec 2026");
});
