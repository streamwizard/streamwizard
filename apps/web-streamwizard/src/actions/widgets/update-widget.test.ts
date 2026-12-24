import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

// A save is based on the version of the widget the editor loaded or last saved.
// When the stored widget is newer, the save is refused and writes nothing.

const WIDGET_ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const LOADED = "2026-01-01T10:00:00.000001+00:00";

type Row = Record<string, unknown>;
let row: Row;
let readError: { message: string } | null;
const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" }),
}));
const realQueries = { ...(await import("@repo/supabase/queries/overlays/widgets")) };
mock.module("@repo/supabase/queries/overlays/widgets", () => ({
  ...realQueries,
  // As the real one: tested with the query, in packages/supabase.
  updateOverlayWidget: async (_client: unknown, id: string, userId: string, updates: Row, version?: string) => {
    if (row.id !== id || row.user_id !== userId || (version && row.updated_at !== version)) return { data: null, error: null };
    Object.assign(row, JSON.parse(JSON.stringify(updates)));
    return { data: { updated_at: row.updated_at }, error: null };
  },
  selectOverlayWidget: async (_client: unknown, id: string, userId: string) => {
    if (readError) return { data: null, error: readError };
    if (row.id !== id || row.user_id !== userId) return { data: null, error: { code: "PGRST116", message: "no rows" } };
    return { data: { ...row }, error: null };
  },
}));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
afterAll(() => {
  mock.module("@/lib/auth", () => realAuth);
  mock.module("@repo/supabase/queries/overlays/widgets", () => realQueries);
  reported.mockRestore();
});

const { updateWidget } = await import("./widget-library");

const FIELDS = { color: { type: "colorpicker", value: "#fff" } } as const;

beforeEach(() => {
  readError = null;
  row = {
    id: WIDGET_ID, user_id: "user-1", name: "Counter", description: "", html: "<p>", js: "one", extra_css: "",
    fields: {}, tags: ["irl"], updated_at: LOADED,
  };
});

test("two tabs with the same widget: the second save is refused and overwrites nothing", async () => {
  const first = await updateWidget(WIDGET_ID, { js: "from tab one", version: LOADED });
  expect(first.error).toBeNull();
  expect(first.version).toBe(row.updated_at as string);
  expect(first.version).not.toBe(LOADED);

  const second = await updateWidget(WIDGET_ID, { js: "from tab two", html: "<b>", version: LOADED });
  expect(second.error).toContain("saved somewhere else");
  expect(second.version).toBeUndefined();
  expect(row).toMatchObject({ js: "from tab one", html: "<p>", updated_at: first.version });

  // The first tab goes on from its own save.
  await new Promise((resolve) => setTimeout(resolve, 2));
  expect((await updateWidget(WIDGET_ID, { js: "again", version: first.version })).error).toBeNull();
  expect(row).toMatchObject({ js: "again" });
});

test("sending the same save again is fine: it is what is stored", async () => {
  const save = { name: "Counter ", js: "new", fields: FIELDS, tags: ["irl"], version: LOADED };
  const first = await updateWidget(WIDGET_ID, save);
  // jsonb gives an object back with its keys in another order.
  row.fields = { color: { value: "#fff", type: "colorpicker" } };
  expect(await updateWidget(WIDGET_ID, save)).toEqual({ error: null, version: first.version });
});

test("a failed look at the stored widget is not taken for a widget that is gone", async () => {
  readError = { message: "connection reset" };
  const { error } = await updateWidget(WIDGET_ID, { js: "x", version: "2025-01-01T00:00:00+00:00" });
  expect(error).toBe("Couldn't save that widget. Try again?");
});

test("a tab from before the check sends no version and still saves", async () => {
  expect((await updateWidget(WIDGET_ID, { js: "old tab" })).error).toBeNull();
  expect(row).toMatchObject({ js: "old tab" });
  // The version is only compared, never stored.
  expect(row).not.toHaveProperty("version");
});

test("a widget that is gone, or someone else's, is not found", async () => {
  row.user_id = "user-2";
  expect(await updateWidget(WIDGET_ID, { js: "x", version: LOADED })).toEqual({ error: "Widget not found" });
  expect(await updateWidget(WIDGET_ID, { js: "x" })).toEqual({ error: "Widget not found" });
  expect(row).toMatchObject({ js: "one" });
});
