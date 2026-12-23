import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { SavedOverlayItem } from "./items";

// saveAllOverlayItems is the only path that writes and deletes overlay items.
// It runs here against an in-memory scene that behaves like the tables: ids
// and timestamps come from the "database", and any step can be made to fail.

const SCENE_ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [KEPT, REMOVED, DEAD] = [uuid(1), uuid(2), uuid(3)];
const GROUP = uuid(50);

type Row = Record<string, unknown> & { id: string };
type Result = { data: unknown; error: unknown };

let owner: string;
let scene: Row;
let items: Map<string, Row>;
let groups: Map<string, Row>;
let writes: string[];
let failing: string | null;
let clock: number;
let nextId: number;

const now = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();
/** Runs a fake query, unless this test makes it fail. */
const query = (name: string, run: () => unknown): Result =>
  failing === name ? { data: null, error: { message: "connection reset" } } : { data: run(), error: null };
const write = (name: string, run: () => unknown): Result => {
  writes.push(name);
  return query(name, run);
};

const queries = await import("@repo/supabase/queries/overlays/overlays");
const fakes: Record<string, (...args: never[]) => Promise<unknown>> = {
  getOverlaySceneRow: async (_c: never, _id: never, userId: string) =>
    userId === owner ? { data: scene, error: null } : { data: null, error: { code: "PGRST116" } },
  getOverlayItems: async () => query("getOverlayItems", () => [...items.values()]),
  getOverlayItemGroups: async () => query("getOverlayItemGroups", () => [...groups.values()]),
  getOverlayScene: async () => ({ scene, items: [...items.values()], groups: [...groups.values()], error: null }),
  updateOverlayScene: async (_c: never, _id: never, _user: never, updates: object) =>
    write("updateOverlayScene", () => (scene = { ...scene, ...updates, updated_at: now() })),
  deleteOverlayItemsByIds: async (_c: never, ids: string[]) =>
    write("deleteOverlayItemsByIds", () => ids.forEach((id) => items.delete(id))),
  upsertOverlayItemsReturningRows: async (_c: never, rows: Row[]) =>
    write("upsertOverlayItemsReturningRows", () =>
      rows.map((row) => {
        items.set(row.id, { ...items.get(row.id), ...row, updated_at: now() });
        return items.get(row.id);
      }),
    ),
  insertOverlayItemsReturningRows: async (_c: never, rows: Row[]) =>
    write("insertOverlayItemsReturningRows", () =>
      rows.map((row) => {
        const id = uuid(nextId++);
        items.set(id, { ...row, id, updated_at: now() });
        return items.get(id);
      }),
    ),
  upsertOverlayItemGroups: async (_c: never, rows: Row[]) =>
    write("upsertOverlayItemGroups", () => rows.forEach((row) => groups.set(row.id, row))),
  deleteOverlayItemGroupsByIds: async (_c: never, _scene: never, ids: string[]) =>
    write("deleteOverlayItemGroupsByIds", () => ids.forEach((id) => groups.delete(id))),
};
for (const [name, fake] of Object.entries(fakes)) {
  spyOn(queries, name as keyof typeof queries).mockImplementation(fake as never);
}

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

function widget(id: string, extra: Partial<SavedOverlayItem> = {}): SavedOverlayItem {
  return {
    temp_id: id,
    id: id.startsWith("temp-") ? undefined : id,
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
const { getLibraryRootItemFactory } = await import("@/components/overlays/registry/overlay-widget-registry");
const fromLibrary = (type: "irl_speed_widget" | "clips_widget") =>
  getLibraryRootItemFactory(type)!({
    scene: { id: SCENE_ID, width: 1920, height: 1080, items: [] } as never,
    nextId: () => `temp-${nextId++}`,
    maxZ: 0,
  });
nextId = 0;
const speedConfig = fromLibrary("irl_speed_widget")[0]!.config;

const stored = (id: string): Row => {
  const { temp_id: _, ...columns } = widget(id);
  return { ...columns, id, updated_at: now() };
};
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
  writes = [];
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
    expect(writes).toEqual([]);
  });

  test("only what the editor removed is deleted, and only what changed is written", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget("temp-1")], [], await base());
    expect(result.success).toBe(true);
    expect([...items.keys()]).toEqual([KEPT, result.idMap["temp-1"]!]);
    expect(writes.sort()).toEqual([
      "deleteOverlayItemGroupsByIds",
      "deleteOverlayItemsByIds",
      "insertOverlayItemsReturningRows",
    ]);
  });

  test("an item brought back with undo after its row was deleted is stored again under a new id", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget(DEAD)], [], await base());
    expect(items.has(DEAD)).toBe(false);
    expect(items.has(result.idMap[DEAD]!)).toBe(true);
  });

  test("the fields of a new clips widget point at the id it was stored under", async () => {
    const [clips, ...fields] = fromLibrary("clips_widget").map((item) => ({ ...item, temp_id: item.id, id: undefined }));
    const result = await saveAllOverlayItems(SCENE_ID, [clips!, ...fields], [], await base());
    expect(result.error).toBeNull();
    const saved = [...items.values()].filter((row) => row.type === "clip_display_field");
    expect(saved).toHaveLength(fields.length);
    for (const row of saved) expect(row.config).toMatchObject({ parentClipItemId: result.idMap[clips!.temp_id] });
  });

  test("a changed canvas size is stored with the items", async () => {
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], await base({ width: 1280, height: 720 }));
    expect(result.data).toMatchObject({ width: 1280, height: 720 });
    expect(scene).toMatchObject({ width: 1280, height: 720 });
    expect(items.get(KEPT)).toMatchObject({ x: 5 });
  });
});

describe("what a save refuses, without writing anything", () => {
  test("someone else's overlay", async () => {
    const mine = await base();
    owner = "user-2";
    const result = await saveAllOverlayItems(SCENE_ID, [], [], mine);
    expect(result).toMatchObject({ success: false, error: "Not found" });
    expect(writes).toEqual([]);
  });

  test.each(["getOverlayItems", "getOverlayItemGroups"])("a scene it couldn't read (%s)", async (read) => {
    const mine = await base();
    failing = read;
    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT)], [], mine);
    expect(result.success).toBe(false);
    expect(result.error).toContain("couldn't be saved");
    expect(writes).toEqual([]);
  });

  test("a widget with settings that can't be stored, and says which one", async () => {
    const save = async (bad: SavedOverlayItem) =>
      saveAllOverlayItems(SCENE_ID, [widget(KEPT), bad], [], await base({ width: 1280 }));
    expect((await save(widget(REMOVED, { label: "Tiny", w: 10 }))).error).toContain('"Tiny"');
    expect((await save(widget("temp-1", { label: "New one", h: 10 }))).error).toContain('"New one"');
    const orphan = widget("temp-2", { type: "clip_display_field", label: "Clip title", config: {} as never });
    expect((await save(orphan)).error).toContain('"Clip title"');
    expect(writes).toEqual([]);
    expect(scene.width).toBe(1920);
  });
});

describe("saves from two places", () => {
  test("a save from an editor that is behind is refused, and nothing is lost", async () => {
    const [here, there] = [await base(), await base()];
    const added = await saveAllOverlayItems(SCENE_ID, [widget(KEPT), widget(REMOVED), widget("temp-1")], [], there);
    writes = [];

    const result = await saveAllOverlayItems(SCENE_ID, [widget(KEPT, { x: 5 })], [], here);
    expect(result).toMatchObject({ success: false, data: null });
    expect(result.error).toContain("saved somewhere else");
    expect(writes).toEqual([]);
    expect(items.has(added.idMap["temp-1"]!)).toBe(true);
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

  test("a save that broke off halfway can be tried again", async () => {
    const mine = await base();
    const mineItems = [widget(KEPT, { x: 5 }), widget("temp-1")];
    failing = "insertOverlayItemsReturningRows";
    const broken = await saveAllOverlayItems(SCENE_ID, mineItems, [], mine);
    expect(broken).toMatchObject({ success: false, data: null });

    failing = null;
    const again = await saveAllOverlayItems(SCENE_ID, mineItems, [], { ...mine, version: broken.version! });
    expect(again.error).toBeNull();
    expect(items.size).toBe(2);
  });

  test("a group that couldn't be cleaned up doesn't block the next save", async () => {
    failing = "deleteOverlayItemGroupsByIds";
    const first = await saveAllOverlayItems(SCENE_ID, [widget(KEPT)], [], await base());
    expect(first.success).toBe(true);
    failing = null;
    expect((await saveAllOverlayItems(SCENE_ID, [widget(KEPT)], [], first.data!)).error).toBeNull();
    expect(groups.size).toBe(0);
  });
});
