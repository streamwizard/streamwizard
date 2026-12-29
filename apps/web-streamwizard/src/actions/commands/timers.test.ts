import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { ChatTimerValues, SavedTimer } from "@repo/supabase/queries/commands/chat-timers";
import * as tracking from "@/lib/tracking/track";

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let signedIn = true;
let outcome: SavedTimer = "saved";
let there = true;
let calls: unknown[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realTimers = await import("@repo/supabase/queries/commands/chat-timers");
mock.module("@repo/supabase/queries/commands/chat-timers", () => ({
  ...realTimers,
  saveChatTimer: async (_client: unknown, user: string, id: string | null, values: ChatTimerValues) => (calls.push({ user, id, values }), outcome),
  switchChatTimer: async (_client: unknown, user: string, which: unknown, enabled: boolean) => (calls.push({ user, which, enabled }), there ? "Discord" : null),
  deleteChatTimer: async () => there,
}));

const { deleteTimer, saveTimer, switchTimer } = await import("./timers");
const timer: ChatTimerValues = { name: " Discord ", messages: [" Join us "], every_minutes: 15, min_chat_messages: 5, highlight: false, enabled: true };

beforeEach(() => {
  [signedIn, outcome, there, calls] = [true, "saved", true, []];
});

test("saves and switches a timer of the one who is signed in", async () => {
  expect(await saveTimer({ id: null, timer })).toEqual({ success: true, error: null });
  expect(await switchTimer({ id: ID, enabled: false })).toEqual({ success: true, error: null });
  expect(await deleteTimer(ID)).toEqual({ success: true, error: null });
  expect(calls).toEqual([
    { user: "user-1", id: null, values: { ...timer, name: "Discord", messages: ["Join us"] } },
    { user: "user-1", which: { id: ID }, enabled: false },
  ]);
});

test("says what is wrong", async () => {
  expect((await saveTimer({ id: null, timer: { ...timer, every_minutes: 1 } })).error).toContain("between 5 minutes");
  expect(calls).toEqual([]);
  for (const [saved, text] of [["taken", "already have a timer with that name"], ["full", "20 timers"], ["missing", "already gone"]] as const) {
    outcome = saved;
    expect((await saveTimer({ id: ID, timer })).error).toContain(text);
  }
  there = false;
  expect((await switchTimer({ id: ID, enabled: true })).error).toContain("already gone");
  expect((await deleteTimer("x")).error).toContain("already gone");
  signedIn = false;
  for (const { error } of [await saveTimer({ id: null, timer }), await switchTimer({ id: ID, enabled: true }), await deleteTimer(ID)]) expect(error).toContain("sign in again");
});
