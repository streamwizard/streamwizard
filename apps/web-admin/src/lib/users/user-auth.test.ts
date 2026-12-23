import { beforeEach, expect, mock, test } from "bun:test";

let answer: { data: { user: unknown }; error: Error | null };
let reports: string[];

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_error: unknown, context: string) => reports.push(context) }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: { auth: { admin: { getUserById: async () => answer } } },
}));

const { loadUserAuthState } = await import("./user-auth");

beforeEach(() => {
  reports = [];
});

test("a banned user reads as banned, with the note", async () => {
  const ban = { reason: "spam", by: "boss", at: "2026-01-01", discord: true };
  answer = { data: { user: { banned_until: "2126-01-01T00:00:00Z", app_metadata: { ban } } }, error: null };
  const state = await loadUserAuthState("u1");
  expect(state?.bannedUntil).toBe("2126-01-01T00:00:00Z");
  expect(state?.ban).toEqual(ban);
  expect(reports).toEqual([]);
});

test("a failed lookup is reported and isn't an answer", async () => {
  answer = { data: { user: null }, error: new Error("auth down") };
  expect(await loadUserAuthState("u2")).toBeNull();
  expect(reports).toEqual(["users.auth-state"]);
});
