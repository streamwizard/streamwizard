import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { useOverlayStore } from "./overlay-editor-store";
import { makeItem, makeScene } from "./overlay-editor-store.test-kit";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";

/* Undo, redo and "unsaved" in the overlay editor. */

const editor = () => useOverlayStore.getState();
const steps = () => editor().history.past.length;
const item = (id: string) => editor().scene!.items.find((i) => i.id === id)!;
const config = (value: Record<string, unknown>) => value as unknown as OverlayItem["config"];
/** The next event handler: what one handler writes belongs together. */
const nextHandler = () => new Promise((resolve) => setTimeout(resolve, 0));

let now = 0;
async function wait(ms: number) {
  await nextHandler();
  now += ms;
  setSystemTime(new Date(now));
}

beforeEach(() => {
  now = Date.UTC(2026, 9, 26);
  setSystemTime(new Date(now));
  editor().setScene(
    makeScene(
      [
        makeItem("c", 3, { group_id: "g", x: 400 }),
        makeItem("b", 2, { group_id: "g", w: 150 }),
        makeItem("a", 1, { config: config({ text: "one", color: "#fff" }) }),
      ],
      [{ id: "g", scene_id: "scene-1", parent_group_id: null, label: "Group 1" }]
    )
  );
  editor().setSelectedItems([]);
});
afterEach(() => {
  setSystemTime();
});

/** Every edit the editor offers, with the selection it works on. */
const EDITS: [string, string[], () => void][] = [
  ["addItem", [], () => editor().addItem("text_widget")],
  ["addCustomWidget", [], () => editor().addCustomWidget("00000000-0000-4000-8000-000000000001")],
  ["updateItem, a setting", [], () => editor().updateItem("a", { config: config({ text: "two", color: "#fff" }) })],
  ["updateItem, the frame", [], () => editor().updateItem("a", { x: 500 })],
  ["removeItem", [], () => editor().removeItem("a")],
  ["removeSelectedItems", ["b", "c"], () => editor().removeSelectedItems()],
  ["duplicateItem", [], () => editor().duplicateItem("a")],
  ["duplicateSelectedItems", ["b", "c"], () => editor().duplicateSelectedItems()],
  ["nudgeSelected", ["a", "b"], () => editor().nudgeSelected(10, 0)],
  ["alignSelected, one widget", ["a"], () => editor().alignSelected("right")],
  ["alignSelected, more", ["a", "b"], () => editor().alignSelected("left")],
  ["distributeSelected", ["a", "b", "c"], () => editor().distributeSelected("horizontal")],
  ["matchSizeSelected", ["a", "b"], () => editor().matchSizeSelected("both")],
  ["flipSelected", ["a", "b"], () => editor().flipSelected("horizontal")],
  ["reorderItem", [], () => editor().reorderItem("a", "up")],
  ["setLayerOrder", [], () => editor().setLayerOrder(["a", "b", "c"])],
  ["bringToFront", [], () => editor().bringToFront("a")],
  ["sendToBack", [], () => editor().sendToBack("c")],
  ["reorderNode", [], () => editor().reorderNode({ kind: "group", id: "g" }, "down")],
  ["setChildOrder", [], () => editor().setChildOrder("g", [{ kind: "item", id: "b" }, { kind: "item", id: "c" }])],
  ["renameItem", [], () => editor().renameItem("a", "Title")],
  ["toggleItemVisibility", [], () => editor().toggleItemVisibility("a")],
  ["toggleItemLock", [], () => editor().toggleItemLock("a")],
  ["groupSelected", ["a", "b"], () => editor().groupSelected()],
  ["ungroupSelected", ["b", "c"], () => editor().ungroupSelected()],
  ["renameGroup", [], () => editor().renameGroup("g", "Bottom bar")],
  ["moveNodeToGroup", [], () => editor().moveNodeToGroup({ kind: "item", id: "a" }, "g")],
  ["toggleGroupVisibility", [], () => editor().toggleGroupVisibility("g")],
  ["toggleGroupLock", [], () => editor().toggleGroupLock("g")],
  ["setSceneResolution", [], () => editor().setSceneResolution(1280, 720, "scale")],
];

describe("every edit", () => {
  test.each(EDITS)("%s is one undo step, and undoing it is saved again", async (_name, selection, act) => {
    editor().updateItem("b", { label: "Before" });
    await wait(1000);
    editor().setSelectedItems(selection);
    editor().undo();
    expect(editor()).toMatchObject({ isDirty: false, history: { past: [], future: [{}] } });

    editor().setSelectedItems(selection);
    const loaded = editor().scene!;
    act();
    // A new edit is the end of what could be redone.
    expect(editor()).toMatchObject({ isDirty: true, history: { past: [{}], future: [] } });
    const edited = editor().scene!;

    editor().undo();
    expect(editor().isDirty).toBe(false);
    expect(editor().scene).toEqual(loaded);

    editor().redo();
    expect(editor()).toMatchObject({ isDirty: true, history: { past: [{}], future: [] } });
    expect(editor().scene).toEqual(edited);
  });

  /** The same functions where there is nothing to change. */
  const NOTHING: [string, string[], () => void][] = [
    ["a field that gets the focus", [], () => editor().closeStep()],
    ["the same setting", [], () => editor().updateItem("a", { config: config({ color: "#fff", text: "one" }) })],
    ["the same frame", [], () => editor().updateItem("a", { x: 100, y: 50 })],
    ["the same name", [], () => editor().renameItem("a", "a")],
    ["the same group name", [], () => editor().renameGroup("g", "Group 1")],
    ["a widget dropped back in its place", [], () => editor().setLayerOrder(["c", "b", "a", "edge"])],
    ["a row dropped back in its place", [], () => editor().setChildOrder("g", [{ kind: "item", id: "c" }, { kind: "item", id: "b" }])],
    ["a widget that is in front already", [], () => editor().bringToFront("c")],
    ["a nudge against the edge", ["edge"], () => editor().nudgeSelected(-10, 0)],
    ["the size it already has", [], () => editor().setSceneResolution(1920, 1080, "scale")],
    ["the group it is already in", [], () => editor().moveNodeToGroup({ kind: "item", id: "b" }, "g")],
  ];

  test.each(NOTHING)("%s adds no step and keeps redo", async (_name, selection, act) => {
    const { scene } = editor();
    const items = scene!.items.map((i) => ({ ...i, z_index: i.z_index + 1 }));
    editor().setScene({ ...scene!, items: [...items, makeItem("edge", 1, { x: 0 })] });
    editor().toggleItemLock("a");
    editor().undo();
    editor().setSelectedItems(selection);
    const { history, scene: before } = editor();

    act();
    await nextHandler();
    expect(editor().history).toBe(history);
    expect(editor().scene).toBe(before);
    expect(editor().isDirty).toBe(false);
    editor().redo();
    expect(item("a").is_locked).toBe(true);
  });
});

describe("edits that belong together", () => {
  test("typing in a field is one step, however slowly, until the field gets the focus again", async () => {
    editor().closeStep();
    for (const label of ["T", "Ti", "Title"]) {
      editor().updateItem("a", { label });
      await wait(3000);
    }
    expect(steps()).toBe(1);

    editor().closeStep();
    editor().updateItem("a", { label: "Title 2" });
    await wait(0);
    expect(steps()).toBe(2);

    editor().undo();
    expect(item("a").label).toBe("Title");
    editor().undo();
    expect(item("a").label).toBe("a");
    expect(editor().isDirty).toBe(false);
  });

  test("a drag of several widgets is one step, and the next drag is another", async () => {
    const drag = async (positions: number[]) => {
      editor().closeStep();
      for (const x of positions) {
        for (const id of ["b", "c"]) editor().updateItem(id, { x }, { step: "drag" });
        await wait(1000);
      }
    };
    await drag([310, 320, 330]);
    expect(steps()).toBe(1);
    await drag([400]);
    expect(steps()).toBe(2);

    editor().undo();
    expect([item("b").x, item("c").x]).toEqual([330, 330]);
    editor().undo();
    expect([item("b").x, item("c").x]).toEqual([200, 400]);
    expect(editor().isDirty).toBe(false);
  });

  test("a held arrow key is one step, and pressing it again later is another", async () => {
    editor().setSelectedItems(["a"]);
    for (let i = 0; i < 3; i++) {
      editor().nudgeSelected(1, 0);
      await wait(50);
    }
    expect(steps()).toBe(1);
    await wait(1000);
    editor().nudgeSelected(1, 0);
    expect(steps()).toBe(2);
  });

  test("typing on after an undo starts a step of its own", async () => {
    editor().updateItem("a", { label: "Title" });
    await wait(0);
    editor().undo();
    editor().updateItem("a", { label: "Other" });
    expect(editor().history.future).toEqual([]);
    editor().undo();
    expect(item("a").label).toBe("a");
  });

  test("a change nobody made by hand is unsaved without being a step", () => {
    editor().toggleItemLock("a");
    editor().undo();
    const { history } = editor();
    editor().updateItem("a", { h: 150 }, { history: false });
    expect(editor().isDirty).toBe(true);
    expect(editor().history).toBe(history);
  });
});

describe("with a save under way", () => {
  /** What the editor gets back: the same overlay in rows of its own, on the next version. */
  const stored = (scene: NonNullable<ReturnType<typeof editor>["scene"]>) => ({ ...structuredClone(scene), version: "v2" });

  test("undoing back to what was saved is saved, going past it isn't", async () => {
    editor().renameItem("a", "First");
    const sent = editor().startSave()!;
    editor().finishSave(sent, stored(sent));
    expect(editor().isDirty).toBe(false);

    editor().renameItem("a", "Second");
    editor().undo();
    expect(editor()).toMatchObject({ isDirty: false, scene: { version: "v2" } });
    editor().undo();
    expect(item("a").label).toBe("a");
    expect(editor().isDirty).toBe(true);
    editor().redo();
    expect(editor().isDirty).toBe(false);
  });

  test("typing on after the save starts a step of its own, so one undo is back at what was saved", () => {
    editor().updateItem("a", { label: "T" });
    const sent = editor().startSave()!;
    editor().finishSave(sent, stored(sent));
    editor().updateItem("a", { label: "Ti" });
    editor().undo();
    expect(item("a").label).toBe("T");
    expect(editor().isDirty).toBe(false);
  });

  test("an edit made meanwhile stays unsaved, and undoing it is what was saved", () => {
    editor().renameItem("a", "Sent");
    const sent = editor().startSave()!;
    editor().renameItem("a", "Later");
    editor().finishSave(sent, stored(sent));
    expect(editor()).toMatchObject({ isDirty: true, scene: { version: "v2" } });

    editor().undo();
    expect(item("a").label).toBe("Sent");
    expect(editor().isDirty).toBe(false);
  });

  test("typing goes on as one step", async () => {
    editor().closeStep();
    editor().updateItem("a", { label: "T" });
    await wait(500);
    const sent = editor().startSave()!;
    editor().updateItem("a", { label: "Ti" });
    await wait(500);
    editor().finishSave(sent, stored(sent));
    editor().updateItem("a", { label: "Tit" });
    expect(steps()).toBe(1);
  });

  test("undoing what is being saved is unsaved, unless the save is refused", () => {
    editor().renameItem("a", "Sent");
    const refused = editor().startSave()!;
    editor().undo();
    expect(editor().isDirty).toBe(true);
    editor().failSave(refused);
    expect(editor().isDirty).toBe(false);

    editor().renameItem("a", "Sent");
    const sent = editor().startSave()!;
    editor().undo();
    editor().finishSave(sent, stored(sent));
    expect(editor()).toMatchObject({ isDirty: true, scene: { version: "v2" } });
    editor().redo();
    expect(editor().isDirty).toBe(false);
  });

  test("a refused save leaves the overlay as it was: undoing back to it is saved", () => {
    editor().renameItem("a", "Sent");
    const sent = editor().startSave()!;
    editor().failSave(sent);
    expect(editor().isDirty).toBe(true);
    editor().undo();
    expect(editor().isDirty).toBe(false);
  });

  test("a save without an answer may be stored, so undoing it is unsaved", () => {
    editor().renameItem("a", "Sent");
    const sent = editor().startSave()!;
    editor().loseSave(sent);
    editor().undo();
    expect(editor().isDirty).toBe(true);

    // Sending it again and being refused doesn't say what is stored either.
    expect(editor().startSave()).toBe(sent);
    editor().failSave(sent);
    expect(editor().isDirty).toBe(true);
  });
});

describe("what the editor fills in by itself", () => {
  const FOUND = { instance_id: "i", field_values: { goal: 5 } };
  const placed = { widget_id: "w", instance_id: "" };
  const filled = config({ ...placed, ...FOUND });

  beforeEach(() => {
    editor().setScene(makeScene([makeItem("a", 1, { config: config(placed) }), makeItem("b", 2)]));
  });

  test("leaves a saved overlay saved, and goes along with the next save", () => {
    editor().fillConfig("a", FOUND);
    expect(item("a").config).toEqual(filled);
    expect(editor()).toMatchObject({ isDirty: false, history: { past: [], future: [] } });
    expect(editor().startSave()).toBeNull();

    editor().renameItem("b", "Title");
    expect(editor().isDirty).toBe(true);
    expect(editor().startSave()!.items.find((i) => i.id === "a")!.config).toEqual(filled);
  });

  test("leaves unsaved work unsaved, and undoing that work is saved with the value still there", () => {
    editor().renameItem("a", "Title");
    editor().fillConfig("a", FOUND);
    expect(editor().isDirty).toBe(true);

    editor().undo();
    expect(editor().isDirty).toBe(false);
    expect(item("a")).toMatchObject({ label: "a", config: filled });
    editor().redo();
    expect(editor().isDirty).toBe(true);
    expect(item("a")).toMatchObject({ label: "Title", config: filled });
  });

  test("never replaces a value that is there, like one typed while it was looked up", () => {
    editor().updateItem("a", { config: config({ ...placed, field_values: { goal: 9 } }) });
    editor().fillConfig("a", FOUND);
    expect(item("a").config).toEqual(config({ widget_id: "w", instance_id: "i", field_values: { goal: 9 } }));
    expect(editor().isDirty).toBe(true);
  });

  test("changes nothing when nothing is missing, or the item is gone", () => {
    editor().fillConfig("a", FOUND);
    const { scene, history } = editor();
    editor().fillConfig("a", { instance_id: "other", field_values: {} });
    editor().fillConfig("gone", FOUND);
    expect(editor().scene).toBe(scene);
    expect(editor().history).toBe(history);
  });

  test("while a save is under way: the answer keeps it, and the overlay is saved", () => {
    editor().renameItem("a", "Sent");
    const sent = editor().startSave()!;
    editor().fillConfig("a", FOUND);
    editor().finishSave(sent, { ...structuredClone(sent), version: "v2" });
    expect(editor()).toMatchObject({ isDirty: false, pendingSave: null, scene: { version: "v2" } });
    expect(item("a").config).toEqual(filled);

    editor().renameItem("a", "Later");
    expect(editor().isDirty).toBe(true);
  });
});
