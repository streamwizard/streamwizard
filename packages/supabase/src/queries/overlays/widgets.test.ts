import { beforeEach, describe, expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { selectPlacedWidget, updateOverlayWidget } from "./widgets";

const OWNER = "11111111-1111-4111-8111-111111111111";
const WIDGET = "22222222-2222-4222-8222-222222222222";
let widgets: TestRow[];

beforeEach(() => {
  widgets = [{ id: WIDGET, user_id: OWNER, js: "stored", updated_at: "v1" }];
});

describe("updateOverlayWidget", () => {
  const save = (version?: string, owner = OWNER) =>
    updateOverlayWidget(createTestClient({ overlay_widgets: widgets }), WIDGET, owner, { js: "new", updated_at: "v2" }, version);

  test("writes over the version it is based on and gives the new one", async () => {
    expect((await save("v1")).data).toMatchObject({ updated_at: "v2" });
    expect(widgets[0]).toMatchObject({ js: "new" });
  });

  test("writes nothing over another version", async () => {
    expect((await save("v0")).data).toBeNull();
    expect(widgets[0]).toMatchObject({ js: "stored", updated_at: "v1" });
  });

  test("without a version it writes, and only to the owner's widget", async () => {
    expect((await save(undefined, "someone-else")).data).toBeNull();
    expect(widgets[0]).toMatchObject({ js: "stored" });
    expect((await save()).data).not.toBeNull();
  });
});

describe("selectPlacedWidget", () => {
  const item = { id: "item", scene_id: "scene", type: "custom_widget", widget_id: WIDGET };
  const placed = (row: TestRow, scene = { sceneId: "scene", userId: OWNER }) =>
    selectPlacedWidget(createTestClient({ overlay_items: [row], overlay_widgets: widgets }), "item", scene);

  test("finds the owner's widget on the item", async () => {
    expect((await placed(item)).data).toMatchObject({ id: WIDGET });
  });

  test.each([
    ["another kind of item", { ...item, type: "text_widget" }],
    ["an item of another scene", { ...item, scene_id: "other" }],
    ["an item without a widget picked", { ...item, widget_id: "" }],
    ["a widget that is gone", { ...item, widget_id: OWNER }],
  ])("finds nothing for %s", async (_what, row) => {
    expect((await placed(row)).data).toBeNull();
  });

  test("finds nothing when the widget is someone else's", async () => {
    expect((await placed(item, { sceneId: "scene", userId: "someone-else" })).data).toBeNull();
  });
});
