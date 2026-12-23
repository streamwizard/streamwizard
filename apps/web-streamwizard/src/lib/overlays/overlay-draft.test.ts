import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  clearOverlayDraft,
  createOpeningDraftReader,
  draftWithAdditions,
  isDraftNewerThan,
  parseOverlayDraft,
  readOverlayDrafts,
  writeOverlayDraft,
  type OverlayDraft,
} from "@/lib/overlays/overlay-draft";
import { installBrowserStorage } from "@/lib/test-storage";
import type { OverlayItem, OverlayItemGroup } from "@repo/ui/components/overlay/types/item";

function makeItem(label: string): OverlayItem {
  return {
    id: "item-1",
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

const sceneWith = (items: OverlayItem[], extra: { groups?: OverlayItemGroup[]; version?: string } = {}) => ({
  id: "scene-1",
  width: 1280,
  height: 720,
  version: "v1",
  items,
  ...extra,
});

const SAVED_AT = "2026-09-01T11:00:00Z";
const BEFORE = "2026-09-01T10:00:00Z";
const AFTER = "2026-09-01T12:00:00Z";
const stored = { id: "scene-1", version: "v2", updated_at: SAVED_AT };

let storage: ReturnType<typeof installBrowserStorage>;
beforeEach(() => {
  storage = installBrowserStorage();
});
afterAll(() => storage.remove());

/** The draft that would be offered first. */
const readOverlayDraft = (sceneId: string) => readOverlayDrafts(sceneId)[0]?.draft ?? null;

/** A draft as another tab, or this one before a reload, left it. */
const leaveDraft = (key: string, label: string, extra: object = {}) =>
  storage.local.set(
    `overlay-draft:scene-1${key}`,
    JSON.stringify({ sceneId: "scene-1", items: [makeItem(label)], savedAt: BEFORE, baseVersion: "v1", ...extra })
  );

test("a written draft reads back with its items", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]), new Set());
  const draft = readOverlayDraft("scene-1");
  expect(draft?.items).toHaveLength(1);
  expect(draft?.items[0]?.label).toBe("Hello");
});

test("a draft keeps the canvas size its items were laid out for", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]), new Set());
  expect(readOverlayDraft("scene-1")).toMatchObject({ width: 1280, height: 720 });
});

test("a draft from before groups and sizes were kept still reads", () => {
  const old = JSON.stringify({ sceneId: "scene-1", items: [makeItem("Old")], savedAt: "2026-09-01T00:00:00Z" });
  expect(parseOverlayDraft(old, "scene-1")).toMatchObject({ items: [{ label: "Old" }], groups: [] });
});

test("a draft keeps the groups", () => {
  const group = { id: "g-1", scene_id: "scene-1", parent_group_id: null, label: "Header" };
  writeOverlayDraft(sceneWith([{ ...makeItem("Hello"), group_id: "g-1" }], { groups: [group] }), new Set());
  const draft = readOverlayDraft("scene-1");
  expect(draft?.groups).toEqual([group]);
  expect(draft?.items[0]?.group_id).toBe("g-1");
});

test("restoring keeps what was added elsewhere after the draft, not what was deleted in it", () => {
  const named = (id: string) => ({ ...makeItem(id), id });
  writeOverlayDraft(sceneWith([named("kept")]), new Set(["kept", "deleted-in-draft"]));
  const now = { items: [named("kept"), named("deleted-in-draft"), named("added-elsewhere")], groups: [] };
  const draft = readOverlayDraft("scene-1")!;
  expect(draftWithAdditions(draft, now).items.map((i) => i.id)).toEqual(["kept", "added-elsewhere"]);
  // An older draft doesn't say what it knew.
  expect(draftWithAdditions({ ...draft, storedItemIds: undefined }, now).items.map((i) => i.id)).toEqual(["kept"]);
});

test("clearing removes the draft", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]), new Set());
  clearOverlayDraft("scene-1");
  expect(readOverlayDraft("scene-1")).toBeNull();
});

test("drafts are scoped per scene", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]), new Set());
  expect(readOverlayDraft("scene-2")).toBeNull();
});

test("a draft claiming another scene is refused", () => {
  const foreign = JSON.stringify({ sceneId: "scene-9", items: [], savedAt: "2026-09-01T00:00:00Z" });
  expect(parseOverlayDraft(foreign, "scene-1")).toBeNull();
});

test("junk in storage parses as no draft", () => {
  expect(parseOverlayDraft("{not json", "scene-1")).toBeNull();
  expect(parseOverlayDraft(JSON.stringify({ sceneId: "scene-1" }), "scene-1")).toBeNull();
  const noItem = { sceneId: "scene-1", items: [{ id: "a" }], savedAt: "2026-09-01T00:00:00Z" };
  expect(parseOverlayDraft(JSON.stringify(noItem), "scene-1")).toBeNull();
});

test("a draft bigger than the cap is not stored", () => {
  writeOverlayDraft(sceneWith([makeItem("x".repeat(2_100_000))]), new Set());
  expect(storage.local.size).toBe(0);
});

test("an oversized write clears a draft that was already there", () => {
  writeOverlayDraft(sceneWith([makeItem("small")]), new Set());
  writeOverlayDraft(sceneWith([makeItem("x".repeat(2_100_000))]), new Set());
  expect(readOverlayDraft("scene-1")).toBeNull();
});

const draftAt = (savedAt: string): OverlayDraft => ({ sceneId: "scene-1", items: [], groups: [], savedAt });

test("a draft newer than the server copy is worth offering", () => {
  expect(isDraftNewerThan(draftAt("2026-09-01T12:00:00Z"), "2026-09-01T11:00:00Z")).toBe(true);
});

test("a draft older than the server copy is stale", () => {
  expect(isDraftNewerThan(draftAt("2026-09-01T10:00:00Z"), "2026-09-01T11:00:00Z")).toBe(false);
});

test("an unreadable timestamp never offers", () => {
  expect(isDraftNewerThan(draftAt("whenever"), "2026-09-01T11:00:00Z")).toBe(false);
});

test("a draft from when new widgets had temporary ids gets ids they can be stored under", () => {
  const clips = { ...makeItem("Clips"), id: "temp-1", type: "clips_widget" };
  const title = { ...makeItem("Title"), id: "temp-2", config: { parentClipItemId: "temp-1", fieldKey: "title" } };
  leaveDraft("", "", { items: [clips, title, makeItem("Saved")] });
  const [first, second, third] = readOverlayDraft("scene-1")!.items;
  expect(first!.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(second!.id).not.toBe(first!.id);
  expect(second!.config).toMatchObject({ parentClipItemId: first!.id, fieldKey: "title" });
  expect(third!.id).toBe("item-1");
});

test.each([
  ["based on the stored version", { baseVersion: "v2" }, true, false],
  // The clock says nothing here: it is the browser's, and it may be off.
  ["based on an older version, written before the last save", { baseVersion: "v1" }, true, true],
  ["based on an older version, written after the last save", { baseVersion: "v1", savedAt: AFTER }, true, true],
  ["that has no version, newer than the last save", { baseVersion: undefined, savedAt: AFTER }, true, false],
  ["that has no version, older than the last save", { baseVersion: undefined }, false, false],
])("a draft %s", (_what, extra, offered, savedElsewhere) => {
  leaveDraft("", "Unsaved", extra);
  const opening = createOpeningDraftReader()(stored);
  expect(opening.offered !== null).toBe(offered);
  expect(opening.savedElsewhere).toBe(savedElsewhere);
});

test("a tab leaves the drafts of other tabs alone", async () => {
  // Every tab loads the module for itself; a query makes this a second load.
  const otherTab: typeof import("@/lib/overlays/overlay-draft") = await import(`./overlay-draft${"?tab=2"}`);
  otherTab.writeOverlayDraft(sceneWith([makeItem("Refused there")]), new Set());
  writeOverlayDraft(sceneWith([makeItem("Mine")]), new Set());
  expect(readOverlayDrafts("scene-1")).toHaveLength(2);
  clearOverlayDraft("scene-1");
  expect(readOverlayDrafts("scene-1").map(({ draft }) => draft.items[0]!.label)).toEqual(["Refused there"]);
});

test("after a reload a tab gets its own draft before a newer one from another tab", () => {
  leaveDraft(":this-tab-before-the-reload", "Mine");
  leaveDraft(":other-tab", "Theirs", { savedAt: AFTER });
  expect(readOverlayDraft("scene-1")?.items[0]?.label).toBe("Theirs");
  storage.session.set("overlay-draft-key:scene-1", "overlay-draft:scene-1:this-tab-before-the-reload");
  expect(readOverlayDraft("scene-1")?.items[0]?.label).toBe("Mine");
});

test("a tab remembers which draft was its own", () => {
  writeOverlayDraft(sceneWith([makeItem("Mine")]), new Set());
  expect(storage.session.get("overlay-draft-key:scene-1")).toBe(readOverlayDrafts("scene-1")[0]!.key);
});

test("an editor is offered the draft it found on opening, not the ones it writes itself", () => {
  const read = createOpeningDraftReader();
  expect(read(stored).offered).toBeNull();
  writeOverlayDraft(sceneWith([makeItem("Unsaved")]), new Set());
  expect(read(stored).offered).toBeNull();
});

test("opening the overlay again offers what the last visit left unsaved", () => {
  createOpeningDraftReader()(stored);
  writeOverlayDraft(sceneWith([makeItem("Unsaved")]), new Set());
  expect(createOpeningDraftReader()(stored).offered?.draft.items).toMatchObject([{ label: "Unsaved" }]);
});
