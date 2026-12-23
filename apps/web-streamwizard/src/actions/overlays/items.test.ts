import { afterAll, beforeEach, expect, mock, test } from "bun:test";

// Undo after a save brings back elements the table no longer holds. They get
// their old id again, so workflow steps that point at them keep working, but
// never an id some row already has.

const SCENE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OTHER_SCENE = "5b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const TITLE = "7d0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";
const SUBTITLE = "8e0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";

type Row = { id: string; scene_id: string; label: string; z_index: number };
/** overlay_items of every streamer, by id. */
let table = new Map<string, Row>();
const insert = (item: Row) => {
  const row = { ...item, id: item.id ?? crypto.randomUUID() };
  if (table.has(row.id)) throw new Error("duplicate key value violates unique constraint");
  table.set(row.id, row);
  return row;
};
const none = async () => ({ data: [], error: null });

const realAuth = { ...(await import("@/lib/auth")) };
const realCache = { ...(await import("next/cache")) };
const realTrack = { ...(await import("@/lib/tracking/track")) };
const realOverlays = { ...(await import("@repo/supabase/queries/overlays/overlays")) };
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" }) }));
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@/lib/tracking/track", () => ({ ...realTrack, track: async () => {} }));
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlays,
  getOverlaySceneRow: async () => ({ data: { id: SCENE, user_id: "user-1" }, error: null }),
  getOverlayItems: async (_client: unknown, sceneId: string) => ({ data: [...table.values()].filter((row) => row.scene_id === sceneId), error: null }),
  getOverlayItemGroups: none,
  insertOverlayItemsReturningRows: async (_client: unknown, items: Row[]) => ({ data: items.map(insert), error: null }),
  insertOverlayItemsWithFreeIds: async (_client: unknown, items: Row[]) => ({ data: items.flatMap((item) => (table.has(item.id) ? [] : [insert(item)])), error: null }),
}));

const { saveAllOverlayItems } = await import("./items");

afterAll(() => {
  mock.module("@/lib/auth", () => realAuth);
  mock.module("next/cache", () => realCache);
  mock.module("@/lib/tracking/track", () => realTrack);
  mock.module("@repo/supabase/queries/overlays/overlays", () => realOverlays);
});

beforeEach(() => {
  table = new Map();
});

type SavedItem = Parameters<typeof saveAllOverlayItems>[1][number];
const element = (id: string, label: string, z_index = 1) =>
  ({
    id,
    temp_id: id,
    scene_id: SCENE,
    type: "chat_widget",
    x: 0, y: 0, w: 100, h: 100, design_w: 100, design_h: 100,
    crop_top: 0, crop_right: 0, crop_bottom: 0, crop_left: 0,
    anchor_x: "left", anchor_y: "top",
    z_index, rotation: 0, flip_h: false, flip_v: false, opacity: 1, is_visible: true, is_locked: false,
    label,
    config: {},
  }) as unknown as SavedItem;
const save = async (items: SavedItem[]) => {
  const result = await saveAllOverlayItems(SCENE, items, [], []);
  expect(result.error).toBeNull();
  return result;
};

test("an element undo brought back gets its old id again", async () => {
  const { data, idMap } = await save([element(TITLE, "Title"), element("temp-1", "New one", 2)]);
  const [title, added] = data!.items;
  expect(title).toMatchObject({ id: TITLE, label: "Title" });
  expect(added).toMatchObject({ label: "New one" });
  expect(idMap).toEqual({ [TITLE]: TITLE, "temp-1": added!.id });
});

test("an id another overlay's element has is never taken over: the element gets a new one", async () => {
  const theirs: Row = { id: TITLE, scene_id: OTHER_SCENE, label: "Someone else's", z_index: 1 };
  table.set(TITLE, theirs);

  const { data, idMap } = await save([element(TITLE, "Title"), element(SUBTITLE, "Subtitle", 2)]);
  const [title, subtitle] = data!.items;
  expect(title!.id).not.toBe(TITLE);
  expect(idMap[TITLE]).toBe(title!.id);
  expect(subtitle).toMatchObject({ id: SUBTITLE, label: "Subtitle" });
  expect(table.get(TITLE)).toEqual(theirs);
});

test("two elements that ask for the same id both stay, one under a new id", async () => {
  const { data } = await save([element(TITLE, "Title"), element(TITLE, "Copy", 2)]);
  expect(data!.items.map((item) => item.label)).toEqual(["Title", "Copy"]);
  expect(new Set(data!.items.map((item) => item.id)).size).toBe(2);
});
