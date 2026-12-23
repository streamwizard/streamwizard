import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  clearOverlayDraft,
  createOpeningDraftReader,
  isDraftNewerThan,
  openingDraftFor,
  parseOverlayDraft,
  readOverlayDraft,
  writeOverlayDraft,
  type OverlayDraft,
} from "@/lib/overlays/overlay-draft";
import type { OverlayItem, OverlayItemGroup } from "@repo/ui/components/overlay/types/item";

/** The helpers only touch getItem/setItem/removeItem, so this is enough of one. */
function installLocalStorage() {
  const rows = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => void rows.set(key, value),
      removeItem: (key: string) => void rows.delete(key),
    },
  };
  return rows;
}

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

let rows: Map<string, string>;
beforeEach(() => {
  rows = installLocalStorage();
});

// bun runs every test file in one process: a window left behind makes later
// files think they're in a browser (next/image then reads `document`).
afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});

test("a written draft reads back with its items", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]));
  const draft = readOverlayDraft("scene-1");
  expect(draft?.items).toHaveLength(1);
  expect(draft?.items[0]?.label).toBe("Hello");
});

test("a draft keeps the canvas size its items were laid out for", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]));
  expect(readOverlayDraft("scene-1")).toMatchObject({ width: 1280, height: 720 });
});

test("a draft from before groups and sizes were kept still reads", () => {
  const old = JSON.stringify({ sceneId: "scene-1", items: [makeItem("Old")], savedAt: "2026-09-01T00:00:00Z" });
  expect(parseOverlayDraft(old, "scene-1")).toMatchObject({ items: [{ label: "Old" }], groups: [] });
});

test("a draft keeps the groups", () => {
  const group = { id: "g-1", scene_id: "scene-1", parent_group_id: null, label: "Header" };
  writeOverlayDraft(sceneWith([{ ...makeItem("Hello"), group_id: "g-1" }], { groups: [group] }));
  const draft = readOverlayDraft("scene-1");
  expect(draft?.groups).toEqual([group]);
  expect(draft?.items[0]?.group_id).toBe("g-1");
});

test("clearing removes the draft", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]));
  clearOverlayDraft("scene-1");
  expect(readOverlayDraft("scene-1")).toBeNull();
});

test("drafts are scoped per scene", () => {
  writeOverlayDraft(sceneWith([makeItem("Hello")]));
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
  writeOverlayDraft(sceneWith([makeItem("x".repeat(2_100_000))]));
  expect(rows.size).toBe(0);
});

test("an oversized write clears a draft that was already there", () => {
  writeOverlayDraft(sceneWith([makeItem("small")]));
  writeOverlayDraft(sceneWith([makeItem("x".repeat(2_100_000))]));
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

const SAVED_AT = "2026-09-01T11:00:00Z";
const BEFORE = "2026-09-01T10:00:00Z";
const AFTER = "2026-09-01T12:00:00Z";
const stored = { id: "scene-1", version: "v2", updated_at: SAVED_AT };

test.each([
  ["based on the stored version", { ...draftAt(BEFORE), baseVersion: "v2" }, true, false],
  ["from before a save made elsewhere", { ...draftAt(BEFORE), baseVersion: "v1" }, false, false],
  ["still being worked on after a save made elsewhere", { ...draftAt(AFTER), baseVersion: "v1" }, true, true],
  ["of the old kind, newer than the last save", draftAt(AFTER), true, false],
  ["of the old kind, older than the last save", draftAt(BEFORE), false, false],
] as const)("a draft %s", (_what, draft, offered, savedElsewhere) => {
  expect(openingDraftFor(draft, stored)).toEqual({ draft: offered ? draft : null, savedElsewhere });
});

test("an editor is offered the draft it found on opening, not the ones it writes itself", () => {
  const read = createOpeningDraftReader();
  expect(read({ ...stored, version: "v1" }).draft).toBeNull();
  writeOverlayDraft(sceneWith([makeItem("Unsaved")]));
  expect(read({ ...stored, version: "v1" }).draft).toBeNull();
});

test("opening the overlay again offers what the last visit left unsaved", () => {
  createOpeningDraftReader()({ ...stored, version: "v1" });
  writeOverlayDraft(sceneWith([makeItem("Unsaved")]));
  expect(createOpeningDraftReader()({ ...stored, version: "v1" }).draft?.items).toMatchObject([{ label: "Unsaved" }]);
});
