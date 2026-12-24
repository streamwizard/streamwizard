import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { OverlaySceneChanges } from "@repo/supabase/queries/overlays/save-scene";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";

// saveAllOverlayItems is the only path that writes and deletes overlay items.
// It runs here against an in-memory scene that behaves like the tables:
// timestamps come from the "database", and any query can be made to fail.

const SCENE_ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [KEPT, REMOVED, DEAD, NEW] = [uuid(1), uuid(2), uuid(3), uuid(4)];
const GROUP = uuid(50);

type Row = Record<string, unknown> & { id: string };
type Result = { data: unknown; error: unknown };

let owner: string;
let scene: Row;
let items: Map<string, Row>;
let groups: Map<string, Row>;
let failing: string | null;
/** What happens in another tab between the reads of a save and its write. */
let beforeWrite: (() => void) | null;
/** The write goes through, but its answer never arrives. */
let answerLost: boolean;
let clock: number;
let nextId: number;

const now = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();
/** Runs a fake query, unless this test makes it fail. */
const query = (name: string, run: () => unknown): Result =>
  failing === name ? { data: null, error: { message: "connection reset" } } : { data: run(), error: null };

const queries = await import("@repo/supabase/queries/overlays/overlays");
const fakes: Record<string, (...args: never[]) => Promise<unknown>> = {
  getOverlaySceneRow: async (_c: never, _id: never, userId: string) =>
    userId === owner ? { data: scene, error: null } : { data: null, error: { code: "PGRST116" } },
  getOverlayItems: async () => query("getOverlayItems", () => [...items.values()]),
  getOverlayItemGroups: async () => query("getOverlayItemGroups", () => [...groups.values()]),
  getOverlayScene: async () => ({ scene, items: [...items.values()], groups: [...groups.values()], error: null }),
};
for (const [name, fake] of Object.entries(fakes)) {
  spyOn(queries, name as keyof typeof queries).mockImplementation(fake as never);
}

// save_overlay_scene itself is tested in supabase/tests/database/overlay_save.test.sql.
// Like the function, this writes nothing when the overlay changed since it was read.
const saveOverlayScene = spyOn(await import("@repo/supabase/queries/overlays/save-scene"), "saveOverlayScene").mockImplementation(
  (async (_c: never, read: { scene: Row; items: Row[] }, changes: OverlaySceneChanges) => {
    beforeWrite?.();
    if (read.scene !== scene || read.items.length !== items.size || read.items.some((row) => items.get(row.id) !== row)) {
      return { data: null, error: { code: "OV409" }, changedMeanwhile: true, unanswered: false };
    }
    const result = query("saveOverlayScene", () => store(changes));
    if (answerLost) return { data: null, error: { message: "fetch failed", code: "" }, changedMeanwhile: false, unanswered: true };
    return { changedMeanwhile: false, unanswered: false, ...result };
  }) as never,
);
function store({ width, height, ...changes }: OverlaySceneChanges) {
  for (const group of changes.groups) groups.set(group.id, { ...group, scene_id: SCENE_ID });
  for (const id of changes.deletedItemIds) items.delete(id);
  const written = changes.items.map((row) => ({ ...items.get(row.id), ...row, scene_id: SCENE_ID, updated_at: now() }));
  for (const row of written) items.set(row.id, row);
  for (const id of changes.deletedGroupIds) groups.delete(id);
  if (width !== scene.width || height !== scene.height) scene = { ...scene, width, height, updated_at: now() };
  return { scene, items: written };
}
/** What the save handed to the database, by id. */
const written = () => {
  const [, , changes] = saveOverlayScene.mock.calls.at(-1)!;
  return {
    items: changes.items.map((row) => row.id),
    deletedItems: changes.deletedItemIds,
    groups: changes.groups.map((row) => row.id),
    deletedGroups: changes.deletedGroupIds,
  };
};

const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" }),
}));
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { saveAllOverlayItems } = await import("./items");
const { getOverlayScene } = await import("./scenes");

function widget(id: string, extra: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id,
    scene_id: SCENE_ID,
    type: "irl_speed_widget",
    x: 0,
    y: 0,
    anchor_x: "left",
    anchor_y: "top",
    w: 100,
    h: 100,
    design_w: 100,
    design_h: 100,
    crop_top: 0,
    crop_right: 0,
    crop_bottom: 0,
    crop_left: 0,
    z_index: 1,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    opacity: 1,
    is_visible: true,
    is_locked: false,
    label: "Speed",
    group_id: null,
    config: speedConfig,
    ...extra,
  };
}
const { getLibraryRootItemFactory } = await import("@/components/overlays/registry/overlay-widget-data");
const fromLibrary = (type: "irl_speed_widget" | "clips_widget") =>
  getLibraryRootItemFactory(type)!({
    scene: { id: SCENE_ID, width: 1920, height: 1080, items: [] } as never,
    nextId: () => uuid(nextId++),
    maxZ: 0,
  });
nextId = 100;
const speedConfig = fromLibrary("irl_speed_widget")[0]!.config;

const stored = (id: string): Row => ({ ...widget(id), updated_at: now() });
const loaded = async () => (await getOverlayScene(SCENE_ID)).data!;
const base = async (size: { width?: number; height?: number } = {}) => {
  const { version, width, height } = await loaded();
  return { version, width, height, ...size };
};

beforeEach(() => {
  owner = "user-1";
  clock = 0;
  nextId = 100;
  failing = null;
  beforeWrite = null;
  answerLost = false;
  saveOverlayScene.mockClear();
  scene = { id: SCENE_ID, user_id: "user-1", width: 1920, height: 1080, updated_at: now() };
  items = new Map([KEPT, REMOVED].map((id) => [id, stored(id)]));
  groups = new Map([[GROUP, { id: GROUP, scene_id: SCENE_ID, parent_group_id: null, label: "Old" }]]);
});
afterAll(() => {
  mock.restore();
  mock.module("@/lib/auth", () => realAuth);
  mock.module("next/cache", () => realCache);
});

describe("what a save writes", () => {
  test("a scene nobody changed costs no write", async () => {
    groups.clear();
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget(REMOVED)], [], await base());
    expect(result).toMatchObject({ success: true, error: null });
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });

  test("only what the editor removed is deleted, and only what changed is written, all in one go", async () => {
    const group = { id: uuid(51), scene_id: SCENE_ID, parent_group_id: null, label: "Header" };
    const sent = [widget(KEPT), widget(NEW, { group_id: group.id })];
    const result = await saveAllOverlayItems(SCENE_ID, sent, [group], await base());
    expect(result.success).toBe(true);
    expect([...items.keys()]).toEqual([KEPT, NEW]);
    expect(saveOverlayScene).toHaveBeenCalledTimes(1);
    expect(written()).toEqual({ items: [NEW], deletedItems: [REMOVED], groups: [group.id], deletedGroups: [GROUP] });
  });

  test("an item brought back with undo after its row was deleted is stored again", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget(DEAD)], [], await base());
    expect(result.error).toBeNull();
    expect(items.has(DEAD)).toBe(true);
  });

  test("the fields of a new clips widget still point at it once stored", async () => {
    const [clips, ...fields] = fromLibrary("clips_widget");
    const result = await saveAllOverlayItems(SCENE_ID, [clips!, ...fields], [], await base());
    expect(result.error).toBeNull();
    const saved = [...items.values()].filter((row) => row.type === "clip_display_field");
    expect(saved).toHaveLength(fields.length);
    for (const row of saved) expect(row.config).toMatchObject({ parentClipItemId: clips!.id });
  });

  test("a changed canvas size is stored with the items", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], await base({ width: 1280, height: 720 }));
    expect(result.data).toMatchObject({ width: 1280, height: 720 });
    expect(scene).toMatchObject({ width: 1280, height: 720 });
    expect(items.get(KEPT)).toMatchObject({ x: 5 });
  });
});

describe("a canvas size the editor doesn't offer", () => {
  beforeEach(() => {
    scene = { ...scene, width: 20000, height: 50 };
  });

  test("doesn't get in the way of saving an overlay that was imported with it", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], await base());
    expect(result.error).toBeNull();
    expect(items.get(KEPT)).toMatchObject({ x: 5 });
  });

  test("can't be picked as a new size", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT)], [], await base({ width: 19999 }));
    expect(result.error).toContain("canvas size");
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });
});

describe("what a save refuses, without writing anything", () => {
  test("someone else's overlay", async () => {
    const mine = await base();
    owner = "user-2";
    const result = await saveAllOverlayItems(SCENE_ID, [], [], mine);
    expect(result).toMatchObject({ success: false, error: "Not found" });
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });

  test.each(["getOverlayItems", "getOverlayItemGroups"])("a scene it couldn't read (%s)", async (read) => {
    const mine = await base();
    failing = read;
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT)], [], mine);
    expect(result.success).toBe(false);
    expect(result.error).toContain("couldn't be saved");
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });

  test("a widget with settings that can't be stored, and says which one", async () => {
    const save = async (bad: OverlayItem) =>
      saveAllOverlayItems(SCENE_ID, [widget(KEPT), bad], [], await base({ width: 1280 }));
    expect((await save(widget(REMOVED, { label: "Tiny", w: 10 }))).error).toContain('"Tiny"');
    expect((await save(widget(NEW, { label: "New one", h: 10 }))).error).toContain('"New one"');
    const orphan = widget(NEW, { type: "clip_display_field", label: "Clip title", config: {} as never });
    expect((await save(orphan)).error).toContain('"Clip title"');
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });
});

describe("saves from two places", () => {
  test("a save from an editor that is behind is refused, and nothing is lost", async () => {
    const [here, there] = [await base(), await base()];
    await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget(REMOVED), widget(NEW)], [], there);
    saveOverlayScene.mockClear();

    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], here);
    expect(result).toMatchObject({ success: false, data: null });
    expect(result.error).toContain("saved somewhere else");
    expect(saveOverlayScene).not.toHaveBeenCalled();
    expect(items.has(NEW)).toBe(true);
  });

  test("so is one that is overtaken by another save while it is under way", async () => {
    const mine = await base();
    beforeWrite = () => {
      beforeWrite = null;
      items.set(REMOVED, { ...items.get(REMOVED)!, x: 7, updated_at: now() });
    };
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], mine);
    expect(result).toMatchObject({ success: false, data: null });
    expect(result.error).toContain("saved somewhere else");
    expect(items.get(KEPT)).toMatchObject({ x: 0 });
    expect(items.get(REMOVED)).toMatchObject({ x: 7 });
  });

  test("an editor can keep saving on the version its last save gave back", async () => {
    let mine = await base();
    for (const x of [1, 2, 3]) {
      const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x })], [], mine);
      expect(result.error).toBeNull();
      expect(result.data!.version).toBe((await loaded()).version);
      mine = result.data!;
    }
    expect(items.get(KEPT)).toMatchObject({ x: 3 });
  });

  test("a save says when the overlay was last saved", async () => {
    const before = await loaded();
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], before);
    expect(result.data!.updated_at > before.updated_at).toBe(true);
    expect((await loaded()).updated_at).toBe(result.data!.updated_at);
  });

  test("a save that fails leaves the overlay as it was, and can be tried again", async () => {
    const before = await loaded();
    const mineItems = [widget(KEPT, { x: 5 }), widget(NEW)];
    failing = "saveOverlayScene";
    const failed = await saveAllOverlayItems(SCENE_ID, mineItems, [], before);
    expect(failed).toEqual({ success: false, error: expect.stringContaining("couldn't be saved"), data: null });
    expect(await loaded()).toEqual(before);

    failing = null;
    expect((await saveAllOverlayItems(SCENE_ID, mineItems, [], before)).error).toBeNull();
    expect([...items.keys()]).toEqual([KEPT, NEW]);
  });

  test("sending a save once more, after its answer got lost, gives that answer", async () => {
    const mine = await base({ width: 1280, height: 720 });
    const group = { id: uuid(51), scene_id: SCENE_ID, parent_group_id: null, label: "Header" };
    const sent = [widget(KEPT, { x: 5.1, group_id: group.id }), ...fromLibrary("clips_widget")];
    const first = await saveAllOverlayItems(SCENE_ID, sent, [group], mine);
    expect(first.error).toBeNull();
    saveOverlayScene.mockClear();

    const again = await saveAllOverlayItems(SCENE_ID, sent, [group], mine);
    expect(again.error).toBeNull();
    expect(again.data!.version).toBe(first.data!.version);
    expect(saveOverlayScene).not.toHaveBeenCalled();
  });

  test("a write without an answer says so, and sending it once more settles it", async () => {
    const mine = await base();
    const sent = [widget(KEPT, { x: 5 }), widget(NEW)];
    answerLost = true;
    const lost = await saveAllOverlayItems(SCENE_ID, sent, [], mine);
    expect(lost).toMatchObject({ success: false, unconfirmed: true, data: null });
    expect(lost.error).toContain("couldn't confirm");

    answerLost = false;
    const again = await saveAllOverlayItems(SCENE_ID, sent, [], mine);
    expect(again.error).toBeNull();
    expect(again.data!.version).toBe((await loaded()).version);
    expect(saveOverlayScene).toHaveBeenCalledTimes(1);
  });

  test("also when the first one was still under way", async () => {
    const sent = [widget(KEPT, { x: 5 }), widget(NEW)];
    beforeWrite = () => {
      const [, , changes] = saveOverlayScene.mock.calls[0]!;
      beforeWrite = null;
      store(changes);
    };
    const result = await saveAllOverlayItems(SCENE_ID, sent, [], await base());
    expect(result.error).toBeNull();
    expect(result.data!.version).toBe((await loaded()).version);
    expect(items.get(KEPT)).toMatchObject({ x: 5 });
  });
});
