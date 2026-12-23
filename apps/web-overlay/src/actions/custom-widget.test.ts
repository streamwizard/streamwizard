import { beforeEach, describe, expect, mock, test } from "bun:test";

// loadCustomWidgetData runs on the service role with arguments anyone can
// send. Its input is parsed first, so a bad token, item id or field-values
// object is answered without a database call.

let dbCalls: string[] = [];
/** What the lookups answer; every one finds nothing by default. */
let scene: { data: unknown; error: unknown };
let widget: { data: unknown; error: unknown };
let instance: { data: unknown; error: unknown };

mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realOverlayQueries = await import("@repo/supabase/queries/overlays/overlays");
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlayQueries,
  getOverlaySceneBySubscriberToken: async () => {
    dbCalls.push("scene");
    return scene;
  },
  getOverlayItemById: async () => {
    dbCalls.push("item");
    return { data: { id: ITEM_ID, type: "custom_widget", config: { widget_id: WIDGET_ID, instance_id: INSTANCE_ID } }, error: null };
  },
}));
const realWidgetQueries = await import("@repo/supabase/queries/overlays/widgets");
mock.module("@repo/supabase/queries/overlays/widgets", () => ({
  ...realWidgetQueries,
  selectOverlayWidgetRuntime: async () => {
    dbCalls.push("widget");
    return widget;
  },
  selectWidgetInstanceFieldValues: async () => {
    dbCalls.push("instance");
    return instance;
  },
}));

mock.module("@repo/sentry", () => ({ reportError: () => {} }));

const { loadCustomWidgetData } = await import("./custom-widget");

const TOKEN = "a".repeat(64);
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const WIDGET_ID = "44444444-4444-4444-8444-444444444444";
const INSTANCE_ID = "55555555-5555-4555-8555-555555555555";
const SCENE = { id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222" };
const TIMEOUT = { code: "57014", message: "statement timeout" };
const NO_ROW = { code: "PGRST116" };

beforeEach(() => {
  scene = { data: null, error: null };
  widget = { data: null, error: NO_ROW };
  instance = { data: null, error: NO_ROW };
});

describe("loadCustomWidgetData input", () => {
  beforeEach(() => {
    dbCalls = [];
  });

  const bad: Array<[string, unknown, unknown, unknown]> = [
    ["a short token", "abc", ITEM_ID, undefined],
    ["an upper-case token", "A".repeat(64), ITEM_ID, undefined],
    ["a non-string token", 42, ITEM_ID, undefined],
    ["an item id that isn't a guid", TOKEN, "temp-1", undefined],
    ["field values that aren't an object", TOKEN, ITEM_ID, "nope"],
    ["too many field values", TOKEN, ITEM_ID, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, i]))],
  ];

  for (const [name, token, itemId, fieldValues] of bad) {
    test(`refuses ${name} without touching the database`, async () => {
      const result = await loadCustomWidgetData(token as string, itemId as string, fieldValues as Record<string, unknown>);
      expect(result).toEqual({ data: null, error: "Widget not found" });
      expect(dbCalls).toEqual([]);
    });
  }

  test("well-formed input goes on to the lookup", async () => {
    const result = await loadCustomWidgetData(TOKEN, ITEM_ID, { color: "red" });
    expect(result).toEqual({ data: null, error: "Widget not found" });
    expect(dbCalls).toEqual(["scene"]);
  });
});

describe("loadCustomWidgetData answer", () => {
  const CODE = { html: "<p>hi</p>", js: "", extra_css: "", fields: {} };
  const FAILED = { data: null, error: "Couldn't load this widget.", retry: true as const };

  test("a failed lookup asks the overlay to try again", async () => {
    scene = { data: null, error: TIMEOUT };
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, {})).toEqual(FAILED);
    scene = { data: SCENE, error: null };
    widget = { data: null, error: TIMEOUT };
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, {})).toEqual(FAILED);
  });

  test("a widget doesn't come up with default settings because its own couldn't be read", async () => {
    scene = { data: SCENE, error: null };
    widget = { data: CODE, error: null };
    instance = { data: null, error: TIMEOUT };
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID)).toEqual(FAILED);
  });

  test("a deleted widget is final", async () => {
    scene = { data: SCENE, error: null };
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, {})).toEqual({ data: null, error: "Widget not found" });
  });

  test("a widget whose instance row is gone loads with its defaults", async () => {
    scene = { data: SCENE, error: null };
    widget = { data: CODE, error: null };
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID)).toEqual({ data: { ...CODE, field_values: {} }, error: null });
  });
});
