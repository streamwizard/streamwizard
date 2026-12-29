import { expect, test } from "bun:test";
import type { Quote } from "@repo/supabase/queries/quotes/quotes";
import { searchQuotes } from "./quotes";

const quote = (number: number, text: string, game = ""): Quote => ({ id: String(number), number, text, game, quoted_on: "2026-12-29" });
const quotes = [quote(12, "Pizza is a vegetable"), quote(3, "I ate 12 pies", "Minecraft"), quote(1, "Oops")];
const found = (typed: string) => searchQuotes(quotes, typed).map(({ number }) => number);

test("finds by word, game and number, and everything when nothing is typed", () => {
  expect(found(" ")).toEqual([12, 3, 1]);
  expect(found("PIZZA veg")).toEqual([12]);
  expect(found("minecraft")).toEqual([3]);
  expect(found("#1")).toEqual([1]);
  expect(found("12")).toEqual([12, 3]);
  expect(found("nothing")).toEqual([]);
});
