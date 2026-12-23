import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { SaveOverlayResult } from "@/actions/overlays/items";
import type { EditorScene } from "@/lib/overlays/scene-version";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";

// Saving goes out while the streamer keeps editing. Each test decides when and
// how the server answers.

const shown: Array<["success" | "error", string]> = [];
const realSonner = { ...(await import("sonner")) };
mock.module("sonner", () => ({
  ...realSonner,
  toast: {
    success: (text: string) => shown.push(["success", text]),
    error: (text: string) => shown.push(["error", text]),
  },
}));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

type SaveCall = Parameters<typeof import("@/actions/overlays/items").saveAllOverlayItems>;
let sent: SaveCall[];
let answer: { resolve: (result: SaveOverlayResult) => void; reject: (error: Error) => void };
spyOn(await import("@/actions/overlays/items"), "saveAllOverlayItems").mockImplementation((...call) => {
  sent.push(call);
  return new Promise((resolve, reject) => (answer = { resolve, reject }));
});

const { saveOpenOverlay } = await import("./save-open-overlay");
const { readOverlayDraft } = await import("./overlay-draft");
const { useOverlayStore } = await import("@/stores/overlay-editor-store");

function makeItem(id: string, label = "Text"): OverlayItem {
  return {
    id,
    scene_id: "scene-1",
    type: "text_widget",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    design_w: 100,
    design_h: 100,
    crop_top: 0,
    crop_right: 0,
    crop_bottom: 0,
    crop_left: 0,
    anchor_x: "left",
    anchor_y: "top",
    z_index: 1,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    opacity: 1,
    is_visible: true,
    is_locked: false,
    label,
    config: {} as OverlayItem["config"],
  };
}
const makeScene = (version: string, items: OverlayItem[]): EditorScene => ({
  id: "scene-1",
  user_id: "user-1",
  name: "Scene",
  slug: "scene",
  subscriber_token: "token",
  width: 1920,
  height: 1080,
  is_active: true,
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: "2026-09-01T00:00:00.000Z",
  version,
  items,
  groups: [],
});
const saved = (items: OverlayItem[], idMap: Record<string, string> = {}): SaveOverlayResult => ({
  success: true,
  error: null,
  data: makeScene("v2", items),
  idMap,
});
const refused = (error: string, version?: string): SaveOverlayResult => ({ success: false, error, data: null, idMap: {}, version });

const editor = () => useOverlayStore.getState();
const labels = () => editor().scene!.items.map((item) => [item.id, item.label]);

beforeEach(() => {
  const rows = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => void rows.set(key, value),
      removeItem: (key: string) => void rows.delete(key),
    },
  };
  shown.length = 0;
  sent = [];
  reported.mockClear();
  editor().setScene(makeScene("v1", [makeItem("temp-1"), makeItem("db-9")]));
  editor().markDirty();
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
  delete (globalThis as { window?: unknown }).window;
});

describe("a save with nothing changed since", () => {
  test("puts the stored scene in the editor, clean, with selection and undo intact", async () => {
    editor().selectItem("temp-1");
    editor().updateItem("temp-1", { config: { text: "hi" } as never });
    const saving = saveOpenOverlay();
    expect(sent[0]![3]).toEqual({ version: "v1", width: 1920, height: 1080 });
    answer.resolve(saved([makeItem("db-1"), makeItem("db-9")], { "temp-1": "db-1" }));
    await saving;

    expect(editor().isDirty).toBe(false);
    expect(editor().scene!.version).toBe("v2");
    expect(editor().selectedItemIds).toEqual(["db-1"]);
    expect(editor().history.past.at(-1)!.items.map((item) => item.id)).toEqual(["db-1", "db-9"]);
    expect(shown).toEqual([["success", "Overlay saved"]]);
  });

  test("a clip field in the undo stack follows its parent to the new id", async () => {
    const field = { ...makeItem("temp-c"), config: { parentClipItemId: "temp-1", fieldKey: "title" } as never };
    useOverlayStore.setState({
      history: { past: [{ items: [makeItem("temp-1"), field], groups: [], width: 1920, height: 1080 }], future: [] },
    });
    const saving = saveOpenOverlay();
    answer.resolve(saved([], { "temp-1": "db-1", "temp-c": "db-c" }));
    await saving;
    expect(editor().history.past[0]!.items).toMatchObject([
      { id: "db-1" },
      { id: "db-c", config: { parentClipItemId: "db-1" } },
    ]);
  });
});

describe("edits made while a save is under way", () => {
  test("stay in the editor as unsaved work, on the ids and version that are stored now", async () => {
    editor().selectItem("temp-1");
    const saving = saveOpenOverlay();
    editor().updateItem("temp-1", { label: "Edited" });
    editor().removeItem("db-9");
    useOverlayStore.setState((state) => ({
      scene: { ...state.scene!, items: [...state.scene!.items, makeItem("temp-2", "Added")] },
    }));
    answer.resolve(saved([makeItem("db-1"), makeItem("db-9")], { "temp-1": "db-1" }));
    await saving;

    expect(labels()).toEqual([
      ["db-1", "Edited"],
      ["temp-2", "Added"],
    ]);
    expect(editor().isDirty).toBe(true);
    expect(editor().selectedItemIds).toEqual(["db-1"]);

    void saveOpenOverlay();
    expect(sent[1]![1].map((item) => item.id)).toEqual(["db-1", undefined]);
    expect(sent[1]![3].version).toBe("v2");
  });

  test("a second save waits for the first, and a clean editor has nothing to save", async () => {
    const saving = saveOpenOverlay();
    await saveOpenOverlay();
    expect(sent).toHaveLength(1);
    answer.resolve(saved([makeItem("db-1")]));
    await saving;
    await saveOpenOverlay();
    expect(sent).toHaveLength(1);
  });

  test("an answer that comes after another overlay was opened leaves that one alone", async () => {
    const saving = saveOpenOverlay();
    const other = { ...makeScene("other", [makeItem("db-5")]), id: "scene-2" };
    editor().setScene(other);
    answer.resolve(saved([makeItem("db-1")]));
    await saving;
    expect(editor().scene).toMatchObject({ id: "scene-2", version: "other", items: [{ id: "db-5" }] });
  });
});

describe("a save that doesn't go through", () => {
  test("a refusal is shown, and the work stays in the editor and in this browser", async () => {
    const saving = saveOpenOverlay();
    editor().updateItem("db-9", { label: "Edited" });
    answer.resolve(refused("Saved somewhere else."));
    await saving;

    expect(shown).toEqual([["error", "Saved somewhere else."]]);
    expect(editor()).toMatchObject({ isDirty: true, pendingSave: null, scene: { version: "v1" } });
    expect(labels()).toContainEqual(["db-9", "Edited"]);
    expect(readOverlayDraft("scene-1")!.items.map((item) => item.label)).toContain("Edited");
  });

  test("after a save that got halfway, the next one goes out on the version that is stored now", async () => {
    const saving = saveOpenOverlay();
    answer.resolve(refused("Try again.", "v1-half"));
    await saving;
    void saveOpenOverlay();
    expect(sent[1]![3].version).toBe("v1-half");
  });

  test.each([
    ["no connection", new TypeError("Failed to fetch"), 0],
    ["an unexpected answer", new Error("An unexpected response was received from the server."), 1],
  ])("%s: says so and lets the streamer save again", async (_why, error, reports) => {
    const saving = saveOpenOverlay();
    answer.reject(error);
    await saving;

    expect(shown).toHaveLength(1);
    expect(shown[0]![1]).toContain("couldn't confirm the save");
    expect(reported).toHaveBeenCalledTimes(reports);
    expect(editor()).toMatchObject({ isDirty: true, pendingSave: null });
    void saveOpenOverlay();
    expect(sent).toHaveLength(2);
  });
});
