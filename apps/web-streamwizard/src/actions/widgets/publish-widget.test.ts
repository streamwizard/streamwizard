import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

// A widget has one entry in the library. Publishing it again sends that entry
// in once more; it never adds a second one.

const WIDGET_ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const STORED = "2026-01-01T10:00:00.000001+00:00";
const LISTING = { title: "Counter", description: "Counts", tags: ["irl"] };

type Entry = typeof LISTING & { id: string; widget_id: string; user_id: string };
let entries: Entry[];
let lookupError: { message: string } | null;

const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" }),
}));
const tracked = spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const realQueries = { ...(await import("@repo/supabase/queries/overlays/widgets")) };
mock.module("@repo/supabase/queries/overlays/widgets", () => ({
  ...realQueries,
  selectOverlayWidget: async () => ({ data: { id: WIDGET_ID, updated_at: STORED }, error: null }),
  selectOwnLibraryEntry: async (_client: unknown, widgetId: string, userId: string) => ({
    data: entries.find((entry) => entry.widget_id === widgetId && entry.user_id === userId) ?? null,
    error: lookupError,
  }),
  insertLibraryEntry: async (_client: unknown, entry: Omit<Entry, "id">) => {
    entries.push({ id: `entry-${entries.length + 1}`, ...entry });
    return { error: null };
  },
  resubmitLibraryEntry: async (_client: unknown, id: string, listing: typeof LISTING) => {
    Object.assign(entries.find((entry) => entry.id === id)!, listing);
    return { error: null };
  },
}));
afterAll(() => {
  mock.module("@/lib/auth", () => realAuth);
  mock.module("@repo/supabase/queries/overlays/widgets", () => realQueries);
  tracked.mockRestore();
  reported.mockRestore();
});

const { publishWidgetToLibrary } = await import("./widget-library");

beforeEach(() => {
  entries = [];
  lookupError = null;
});

test("publishing a widget again updates its entry", async () => {
  expect(await publishWidgetToLibrary(WIDGET_ID, LISTING)).toEqual({ error: null });
  expect(await publishWidgetToLibrary(WIDGET_ID, { ...LISTING, title: "Counter 2" })).toEqual({ error: null });
  expect(entries).toEqual([
    { id: "entry-1", widget_id: WIDGET_ID, user_id: "user-1", title: "Counter 2", description: "Counts", tags: ["irl"] },
  ]);
});

test("nothing is submitted when the lookup fails", async () => {
  lookupError = { message: "connection reset" };
  expect(await publishWidgetToLibrary(WIDGET_ID, LISTING)).toEqual({ error: "Couldn't publish that widget. Try again?" });
  expect(entries).toEqual([]);
});

test("a widget that was saved elsewhere since the author opened it is not submitted", async () => {
  const { error } = await publishWidgetToLibrary(WIDGET_ID, { ...LISTING, version: "2026-01-01T09:00:00+00:00" });
  expect(error).toContain("saved somewhere else");
  expect(entries).toEqual([]);

  expect(await publishWidgetToLibrary(WIDGET_ID, { ...LISTING, version: STORED })).toEqual({ error: null });
  expect(entries).toHaveLength(1);
});
