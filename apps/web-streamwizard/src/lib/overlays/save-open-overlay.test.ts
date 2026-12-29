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
const { readOverlayDrafts, writeOverlayDraft } = await import("./overlay-draft");
const { useOverlayStore } = await import("@/stores/overlay-editor-store");
const { installBrowserStorage } = await import("@/lib/test-storage");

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
const saved = (items: OverlayItem[], version = "v2"): SaveOverlayResult => ({
  success: true,
  error: null,
  data: makeScene(version, items),
});
const refused = (error: string): SaveOverlayResult => ({ success: false, error, data: null });

const editor = () => useOverlayStore.getState();
const labels = () => editor().scene!.items.map((item) => [item.id, item.label]);

let removeStorage: () => void;
beforeEach(() => {
  removeStorage = installBrowserStorage().remove;
  shown.length = 0;
  sent = [];
  reported.mockClear();
  editor().restoreScene(makeScene("v1", [makeItem("db-9")]), { items: [makeItem("new-1"), makeItem("db-9")] });
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
  removeStorage();
});

const draft = () => readOverlayDrafts("scene-1")[0]?.draft;

describe("a save with nothing changed since", () => {
  test("puts the stored scene in the editor, clean, with selection and undo intact", async () => {
    editor().selectItem("new-1");
    editor().updateItem("new-1", { config: { text: "hi" } as never });
    const undoSteps = editor().history;
    expect(editor().storedItemIds.has("new-1")).toBe(false);
    const saving = saveOpenOverlay();
    expect(sent[0]![3]).toEqual({ version: "v1", width: 1920, height: 1080 });
    answer.resolve(saved([makeItem("new-1"), makeItem("db-9")]));
    await saving;

    expect(editor()).toMatchObject({ isDirty: false, selectedItemIds: ["new-1"], scene: { version: "v2" } });
    expect(editor().history).toBe(undoSteps);
    expect(editor().storedItemIds.has("new-1")).toBe(true);
    expect(shown).toEqual([["success", "Overlay saved"]]);
  });

  test("removes the draft, also when the editor was closed meanwhile", async () => {
    const saving = saveOpenOverlay();
    writeOverlayDraft(editor().scene!, editor().storedItemIds);
    answer.resolve(saved([makeItem("new-1")]));
    await saving;
    expect(draft()).toBeUndefined();
  });
});

describe("edits made while a save is under way", () => {
  test("stay in the editor as unsaved work, on the ids and version that are stored now", async () => {
    editor().selectItem("new-1");
    const saving = saveOpenOverlay();
    editor().updateItem("new-1", { label: "Edited" });
    editor().removeItem("db-9");
    useOverlayStore.setState((state) => ({
      scene: { ...state.scene!, items: [...state.scene!.items, makeItem("new-2", "Added")] },
    }));
    answer.resolve(saved([makeItem("new-1"), makeItem("db-9")]));
    await saving;

    const edits = [
      ["new-1", "Edited"],
      ["new-2", "Added"],
    ];
    expect(labels()).toEqual(edits);
    expect(editor()).toMatchObject({ isDirty: true, selectedItemIds: ["new-1"] });
    // The draft doesn't wait for the next edit: it has to be based on the new version.
    expect(draft()).toMatchObject({ baseVersion: "v2", items: edits.map(([id, label]) => ({ id, label })) });

    void saveOpenOverlay();
    expect(sent[1]![1].map((item) => item.id)).toEqual(["new-1", "new-2"]);
    expect(sent[1]![3].version).toBe("v2");
  });

  test("undoing to before the save brings the same widget back", async () => {
    editor().removeItem("db-9");
    const saving = saveOpenOverlay();
    answer.resolve(saved([makeItem("new-1")]));
    await saving;
    editor().undo();
    expect(labels().map(([id]) => id)).toEqual(["new-1", "db-9"]);
  });

  test("a second save waits for the first, and a clean editor has nothing to save", async () => {
    const saving = saveOpenOverlay();
    await saveOpenOverlay();
    expect(sent).toHaveLength(1);
    answer.resolve(saved([makeItem("new-1")]));
    await saving;
    await saveOpenOverlay();
    expect(sent).toHaveLength(1);
  });

  test("an answer that comes after another overlay was opened leaves that one alone", async () => {
    const saving = saveOpenOverlay();
    const other = { ...makeScene("other", [makeItem("db-5")]), id: "scene-2" };
    editor().setScene(other);
    answer.resolve(saved([makeItem("new-1")]));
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
    expect(draft()!.items.map((item) => item.label)).toContain("Edited");
  });

  test("nothing of a refused save is stored, so the next one goes out on the same version", async () => {
    const saving = saveOpenOverlay();
    answer.resolve(refused("Try again."));
    await saving;
    void saveOpenOverlay();
    expect(sent[1]).toEqual(sent[0]!);
  });

  test.each([
    ["no connection", new TypeError("Failed to fetch"), 0],
    ["a server that is restarting", new Error("An unexpected response was received from the server."), 0],
    ["anything else", new Error("Something broke"), 1],
  ])("%s: says so and lets the streamer save again", async (_why, error, reports) => {
    const saving = saveOpenOverlay();
    answer.reject(error);
    await saving;

    expect(shown).toHaveLength(1);
    expect(shown[0]![1]).toContain("couldn't confirm the save");
    expect(reported).toHaveBeenCalledTimes(reports);
    expect(editor()).toMatchObject({ isDirty: true, pendingSave: null });
    expect(draft()).toBeDefined();
    void saveOpenOverlay();
    expect(sent).toHaveLength(2);
  });

  test.each([
    ["the server", () => answer.reject(new TypeError("Failed to fetch"))],
    ["the database", () => answer.resolve({ ...refused("We couldn't confirm the save."), unconfirmed: true })],
  ])("saving again after no answer from %s first repeats that save, then sends what was edited since", async (_who, lose) => {
    const lost = saveOpenOverlay();
    lose();
    await lost;
    editor().updateItem("db-9", { label: "Edited" });

    const saving = saveOpenOverlay();
    expect(sent[1]).toEqual(sent[0]!);
    answer.resolve(saved([makeItem("new-1"), makeItem("db-9")]));
    await Bun.sleep(0);
    expect(sent[2]![1].map((item) => item.label)).toEqual(["Text", "Edited"]);
    expect(sent[2]![3].version).toBe("v2");
    answer.resolve(saved([makeItem("new-1"), makeItem("db-9", "Edited")], "v3"));
    await saving;

    expect(editor()).toMatchObject({ isDirty: false, unconfirmedSave: null, scene: { version: "v3" } });
    expect(shown.map(([kind]) => kind)).toEqual(["error", "success"]);
  });
});
