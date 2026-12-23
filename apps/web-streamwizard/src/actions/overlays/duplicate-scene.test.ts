import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// duplicateOverlayScene copies a scene, its groups and its items. The copy is
// complete or it isn't there: a read or write that fails leaves nothing behind.

const SCENE_ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const COPY_ID = "5b2e1d3f-9c8e-4d4b-8f60-2e3d4c5b6f70";
const DB_DOWN = { message: "connection reset", code: "08006" };

type Row = Record<string, unknown>;
type Step = "readItems" | "readGroups" | "insertGroups" | "insertRoots" | "insertChildren";

let failing: Step | null;
let created: Row[];
let deleted: string[];
let groupRows: Row[];
let rootRows: Row[];
let childRows: Row[];

const item = (id: string, type: string, extra: Row = {}): Row => ({
  id,
  scene_id: SCENE_ID,
  type,
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  z_index: 1,
  label: id,
  config: {},
  group_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});
const OUTER = "00000000-0000-4000-8000-000000000001";
const INNER = "00000000-0000-4000-8000-000000000002";
const ITEMS = [
  item("clips", "clips_widget", { group_id: INNER }),
  item("speed", "irl_speed_widget"),
  item("title", "clip_display_field", { config: { parentClipItemId: "clips", fieldKey: "title" } }),
];
const GROUPS = [
  { id: OUTER, scene_id: SCENE_ID, parent_group_id: null, label: "Outer" },
  { id: INNER, scene_id: SCENE_ID, parent_group_id: OUTER, label: "Inner" },
];

const answer = (step: Step, data: unknown) => (failing === step ? { data: null, error: DB_DOWN } : { data, error: null });

const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" }),
}));
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const queries = await import("@repo/supabase/queries/overlays/overlays");
const fakes: Record<string, (...args: never[]) => Promise<unknown>> = {
  getOverlaySceneRow: async () => ({
    data: { id: SCENE_ID, user_id: "user-1", name: "Ride", slug: "ride", width: 1080, height: 1920, render_mode: "gps" },
    error: null,
  }),
  createOverlayScene: async (_client: never, row: Row) => {
    created.push(row);
    return { data: { ...row, id: COPY_ID }, error: null };
  },
  deleteOverlayScene: async (_client: never, id: string) => {
    deleted.push(id);
    return { error: null };
  },
  getAllOverlayItemsByScene: async () => answer("readItems", ITEMS),
  getOverlayItemGroups: async () => answer("readGroups", GROUPS),
  insertOverlayItemGroups: async (_client: never, rows: Row[]) => {
    groupRows = rows;
    return answer("insertGroups", null);
  },
  insertOverlayItemsReturningIds: async (_client: never, rows: Row[]) => {
    rootRows = rows;
    return answer("insertRoots", rows.map((_, i) => ({ id: `new-${i}` })));
  },
  insertOverlayItems: async (_client: never, rows: Row[]) => {
    childRows = rows;
    return answer("insertChildren", null);
  },
};
for (const [name, fake] of Object.entries(fakes)) {
  spyOn(queries, name as keyof typeof queries).mockImplementation(fake as never);
}

const { duplicateOverlayScene } = await import("./scenes");

beforeEach(() => {
  failing = null;
  created = [];
  deleted = [];
  groupRows = [];
  rootRows = [];
  childRows = [];
  reported.mockClear();
});
afterAll(() => {
  mock.restore();
  mock.module("@/lib/auth", () => realAuth);
  mock.module("next/cache", () => realCache);
});

describe("duplicateOverlayScene", () => {
  test("the copy keeps the type, size, group tree and clip fields", async () => {
    const { data, error } = await duplicateOverlayScene(SCENE_ID);
    expect(error).toBeNull();
    expect(data).toMatchObject({ id: COPY_ID, name: "Ride (Copy)", width: 1080, height: 1920, render_mode: "gps" });

    const [outer, inner] = groupRows;
    expect(groupRows).toMatchObject([
      { scene_id: COPY_ID, parent_group_id: null, label: "Outer" },
      { scene_id: COPY_ID, parent_group_id: outer?.id, label: "Inner" },
    ]);
    expect([OUTER, INNER]).not.toContain(outer?.id);

    expect(rootRows.map((row) => [row.type, row.scene_id, row.group_id])).toEqual([
      ["clips_widget", COPY_ID, inner?.id],
      ["irl_speed_widget", COPY_ID, null],
    ]);
    expect(childRows).toMatchObject([{ scene_id: COPY_ID, config: { parentClipItemId: "new-0", fieldKey: "title" } }]);
    expect(deleted).toEqual([]);
  });

  test.each(["readItems", "readGroups"] as Step[])("creates nothing when %s fails", async (step) => {
    failing = step;
    const { data, error } = await duplicateOverlayScene(SCENE_ID);
    expect(data).toBeNull();
    expect(error).toBe("Couldn't duplicate the overlay. Try again?");
    expect(created).toEqual([]);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  test.each(["insertGroups", "insertRoots", "insertChildren"] as Step[])(
    "takes the copy away again when %s fails",
    async (step) => {
      failing = step;
      const { data, error } = await duplicateOverlayScene(SCENE_ID);
      expect(data).toBeNull();
      expect(error).toBe("Couldn't duplicate the overlay. Try again?");
      expect(deleted).toEqual([COPY_ID]);
      expect(reported).toHaveBeenCalledTimes(1);
    },
  );
});
