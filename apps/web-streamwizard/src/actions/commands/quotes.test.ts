import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { QuoteValues } from "@repo/supabase/queries/quotes/quotes";
import * as tracking from "@/lib/tracking/track";

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let signedIn = true;
let isFull = false;
let there = true;
let saved: { id: string | null; values: QuoteValues }[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realQuotes = await import("@repo/supabase/queries/quotes/quotes");
mock.module("@repo/supabase/queries/quotes/quotes", () => ({
  ...realQuotes,
  addQuote: async (_client: unknown, _user: string, values: QuoteValues) => (isFull ? "full" : (saved.push({ id: null, values }), { id: ID, number: 1, ...values })),
  updateQuote: async (_client: unknown, _user: string, id: string, values: QuoteValues) => (there && saved.push({ id, values }), there),
  deleteQuote: async () => there,
}));

const { deleteQuote, saveQuote } = await import("./quotes");
const input = { id: null, text: ' "Hi" ', game: " Minecraft ", date: "2026-12-29" };

beforeEach(() => {
  [signedIn, isFull, there, saved] = [true, false, true, []];
});

test("adds and changes a quote, tidied up", async () => {
  expect(await saveQuote(input)).toEqual({ success: true, error: null });
  expect(await saveQuote({ ...input, id: ID })).toEqual({ success: true, error: null });
  const values = { text: "Hi", game: "Minecraft", quoted_on: "2026-12-29" };
  expect(saved).toEqual([{ id: null, values }, { id: ID, values }]);
});

test("says what is wrong, and saves nothing", async () => {
  expect((await saveQuote({ ...input, text: " " })).error).toBe("Type the quote.");
  expect((await saveQuote({ ...input, text: "x".repeat(401) })).error).toContain("400");
  expect((await saveQuote({ ...input, date: "" })).error).toBe("Pick a date.");
  isFull = true;
  expect((await saveQuote(input)).error).toContain("1000 quotes");
  there = false;
  expect((await saveQuote({ ...input, id: ID })).error).toContain("already gone");
  expect((await deleteQuote(ID)).error).toContain("already gone");
  signedIn = false;
  expect((await saveQuote(input)).error).toContain("sign in again");
  expect((await deleteQuote(ID)).error).toContain("sign in again");
  expect(saved).toEqual([]);
});
