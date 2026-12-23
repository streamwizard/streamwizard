import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// A custom widget loads only when it belongs to the owner of the scene behind
// the overlay token. The lookups below answer the way the database does: a row
// comes back when the id and the owner both match.

const TOKEN = "b".repeat(64);
const SCENE = { id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222" };
const OTHER_USER = "99999999-9999-4999-8999-999999999999";
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const WIDGET_ID = "44444444-4444-4444-8444-444444444444";
const INSTANCE_ID = "55555555-5555-4555-8555-555555555555";
const CODE = { html: "<p>hi</p>", js: "run()", extra_css: "p{}", fields: { color: { type: "text" } } };
const NO_ROW = { data: null, error: { code: "PGRST116" } };

let item: { type: string; config: unknown };
let widgetOwner: string;
let instanceOwner: string;

const overlays = await import("@repo/supabase/queries/overlays/overlays");
const widgets = await import("@repo/supabase/queries/overlays/widgets");
const { loadCustomWidgetData } = await import("./custom-widget");

/** Stands in for a query; only the fields the action reads are filled in. */
const answers = (query: (id: string, scope: string) => unknown) =>
  (async (_client: unknown, id: string, scope: string) => query(id, scope)) as never;

beforeAll(() => {
  spyOn(overlays, "getOverlaySceneBySubscriberToken").mockImplementation(
    answers((token) => (token === TOKEN ? { data: SCENE, error: null } : { data: null, error: null })),
  );
  spyOn(overlays, "getOverlayItemById").mockImplementation(
    answers((id, sceneId) => (id === ITEM_ID && sceneId === SCENE.id ? { data: item, error: null } : { data: null, error: null })),
  );
  spyOn(widgets, "selectOverlayWidgetRuntime").mockImplementation(
    answers((id, userId) => (id === WIDGET_ID && userId === widgetOwner ? { data: CODE, error: null } : NO_ROW)),
  );
  spyOn(widgets, "selectWidgetInstanceFieldValues").mockImplementation(
    answers((id, userId) =>
      id === INSTANCE_ID && userId === instanceOwner ? { data: { field_values: { color: "stored" } }, error: null } : NO_ROW,
    ),
  );
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  item = { type: "custom_widget", config: { widget_id: WIDGET_ID, instance_id: INSTANCE_ID } };
  widgetOwner = SCENE.user_id;
  instanceOwner = SCENE.user_id;
});

describe("loadCustomWidgetData", () => {
  test("returns the scene owner's widget with the field values it was given", async () => {
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, { color: "red" })).toEqual({
      data: { ...CODE, field_values: { color: "red" } },
      error: null,
    });
  });

  test("falls back to the instance row's field values, and only the owner's", async () => {
    expect((await loadCustomWidgetData(TOKEN, ITEM_ID)).data?.field_values).toEqual({ color: "stored" });
    instanceOwner = OTHER_USER;
    expect((await loadCustomWidgetData(TOKEN, ITEM_ID)).data?.field_values).toEqual({});
  });

  test("answers not found for a widget of another user", async () => {
    widgetOwner = OTHER_USER;
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, {})).toEqual({ data: null, error: "Widget not found" });
  });

  test("answers not found for an item of another type", async () => {
    item.type = "text";
    expect(await loadCustomWidgetData(TOKEN, ITEM_ID, {})).toEqual({ data: null, error: "Widget not found" });
  });
});
