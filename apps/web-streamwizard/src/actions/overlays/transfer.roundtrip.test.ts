import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// An exported overlay file is made to be shared: it holds the layout and the
// widget source, and nothing that belongs to the account it came from. Import
// rebuilds the scene with ids of its own, or leaves nothing behind.

type Row = Record<string, unknown>;
type Step = "insertGroups" | "insertRoots" | "insertChildren";

/** Everything that identifies the exporting account, its scene or its rows. */
const PRIVATE = {
  sceneId: "a0000000-0000-4000-8000-000000000001",
  userId: "a0000000-0000-4000-8000-000000000002",
  token: "f".repeat(64),
  slug: "ride-private-slug",
  clipsItem: "a0000000-0000-4000-8000-000000000003",
  fieldItem: "a0000000-0000-4000-8000-000000000004",
  widgetItem: "a0000000-0000-4000-8000-000000000005",
  group: "a0000000-0000-4000-8000-000000000006",
  widget: "a0000000-0000-4000-8000-000000000007",
  instance: "a0000000-0000-4000-8000-000000000008",
};
const NEW_SCENE = "b0000000-0000-4000-8000-000000000001";
const NEW_WIDGET = "b0000000-0000-4000-8000-000000000002";
const newItemId = (index: number) => `b0000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`;

const SAVED_AT = { created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };

const item = (id: string, type: string, config: Row, group_id: string | null = null): Row => ({
  id,
  scene_id: PRIVATE.sceneId,
  type,
  x: 10,
  y: 20,
  w: 300,
  h: 200,
  z_index: 1,
  rotation: 0,
  opacity: 1,
  is_visible: true,
  is_locked: false,
  label: type,
  config,
  group_id,
  ...SAVED_AT,
});

const CLIPS_CONFIG = {
  sourceMode: "folders",
  folderIds: ["folder-1"],
  gameIds: ["game-1"],
  creatorIds: ["creator-1"],
  timeWindow: "all",
  sort: "newest",
  minViewCount: 0,
  isFeaturedOnly: false,
  clipMuted: true,
  clipVolume: 1,
  clipTransition: "cut",
  clipTransitionMs: 400,
};
const CLIP_FIELD_CONFIG = {
  parentClipItemId: PRIVATE.clipsItem,
  fieldKey: "title",
  stackOrder: 0,
  layout: { x: 0, y: 0, w: 100, h: 20, fontSize: 16 },
  isLayoutLocked: false,
};
const CUSTOM_CONFIG = { widget_id: PRIVATE.widget, instance_id: PRIVATE.instance, field_values: { color: "red" } };

const SCENE = {
  scene: {
    id: PRIVATE.sceneId,
    user_id: PRIVATE.userId,
    subscriber_token: PRIVATE.token,
    slug: PRIVATE.slug,
    name: "Ride",
    width: 1080,
    height: 1920,
    render_mode: "gps",
    ...SAVED_AT,
  },
  items: [
    item(PRIVATE.clipsItem, "clips_widget", CLIPS_CONFIG, PRIVATE.group),
    item(PRIVATE.fieldItem, "clip_display_field", CLIP_FIELD_CONFIG),
    item(PRIVATE.widgetItem, "custom_widget", CUSTOM_CONFIG),
  ],
  groups: [{ id: PRIVATE.group, scene_id: PRIVATE.sceneId, parent_group_id: null, label: "Clips", ...SAVED_AT }],
  error: null,
};
const WIDGET = {
  id: PRIVATE.widget,
  user_id: PRIVATE.userId,
  name: "Speed",
  description: "",
  html: "<p>speed</p>",
  js: "run()",
  extra_css: "",
  fields: {},
};

let failing: Step | null;
let written: Record<Step | "scene" | "widget", Row[]>;
let deleted: string[];

const insert = (step: Step, answer: (rows: Row[]) => unknown = () => null) =>
  (async (_client: unknown, rows: Row[]) => {
    written[step] = rows;
    return failing === step ? { data: null, error: { message: "connection reset" } } : { data: answer(rows), error: null };
  }) as never;
const remove = (async (_client: unknown, id: string) => {
  deleted.push(id);
  return { error: null };
}) as never;

const overlays = await import("@repo/supabase/queries/overlays/overlays");
const widgets = await import("@repo/supabase/queries/overlays/widgets");
spyOn(await import("@/lib/auth"), "tryAuthContext").mockResolvedValue({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" } as never);
const track = spyOn(await import("@/lib/tracking/track"), "track").mockResolvedValue(undefined);
spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
spyOn(await import("next/cache"), "revalidatePath").mockImplementation(() => {});
spyOn(overlays, "getOverlayScene").mockResolvedValue(SCENE as never);
spyOn(widgets, "selectOverlayWidgetsByIds").mockResolvedValue({ data: [WIDGET], error: null } as never);
spyOn(widgets, "insertOverlayWidget").mockImplementation((async (_client: unknown, row: Row) => {
  written.widget.push(row);
  return { data: { ...row, id: NEW_WIDGET }, error: null };
}) as never);
spyOn(widgets, "deleteOverlayWidget").mockImplementation(remove);
spyOn(overlays, "createOverlayScene").mockImplementation((async (_client: unknown, row: Row) => {
  written.scene.push(row);
  return { data: { ...row, id: NEW_SCENE }, error: null };
}) as never);
spyOn(overlays, "deleteOverlayScene").mockImplementation(remove);
spyOn(overlays, "insertOverlayItemGroups").mockImplementation(insert("insertGroups"));
spyOn(overlays, "insertOverlayItemsReturningIds").mockImplementation(
  insert("insertRoots", (rows) => rows.map((_, index) => ({ id: newItemId(index) }))),
);
spyOn(overlays, "insertOverlayItems").mockImplementation(insert("insertChildren"));

const { exportOverlayScene, importOverlayScene } = await import("./transfer");

beforeEach(() => {
  failing = null;
  written = { scene: [], widget: [], insertGroups: [], insertRoots: [], insertChildren: [] };
  deleted = [];
});

afterAll(() => {
  mock.restore();
});

/** The file as it is saved and read back. */
async function exportedFile(): Promise<string> {
  const { data, error } = await exportOverlayScene(PRIVATE.sceneId);
  expect(error).toBeNull();
  return JSON.stringify(data);
}

test("an exported file holds the layout and widget source, and no id, slug, owner or token", async () => {
  const file = await exportedFile();
  for (const [name, value] of Object.entries(PRIVATE)) expect(file.includes(value), name).toBe(false);

  const document = JSON.parse(file);
  expect(document.scene).toEqual({ name: "Ride", width: 1080, height: 1920, render_mode: "gps" });
  expect(document.items).toHaveLength(3);
  expect(document.widgets).toMatchObject([{ name: "Speed", html: "<p>speed</p>", js: "run()" }]);
});

describe("importOverlayScene", () => {
  test("points every reference at the new rows and clears the clip filters", async () => {
    expect(await importOverlayScene(await exportedFile())).toMatchObject({ data: { id: NEW_SCENE, name: "Ride" }, error: null });

    expect(written.scene).toMatchObject([{ user_id: "user-1", render_mode: "gps" }]);
    expect(written.widget).toMatchObject([{ user_id: "user-1", js: "run()" }]);
    const [group] = written.insertGroups;
    expect(group).toMatchObject({ scene_id: NEW_SCENE, parent_group_id: null, label: "Clips" });
    expect(written.insertRoots).toMatchObject([
      { scene_id: NEW_SCENE, group_id: group?.id, config: { folderIds: [], gameIds: [], creatorIds: [] } },
      { scene_id: NEW_SCENE, group_id: null, config: { widget_id: NEW_WIDGET, instance_id: "", field_values: { color: "red" } } },
    ]);
    expect(written.insertChildren).toMatchObject([
      { scene_id: NEW_SCENE, config: { parentClipItemId: newItemId(0), fieldKey: "title" } },
    ]);
    expect(deleted).toEqual([]);
  });

  test.each<Step>(["insertGroups", "insertRoots", "insertChildren"])(
    "takes the scene and the copied widget away again when %s fails",
    async (step) => {
      const file = await exportedFile();
      failing = step;
      track.mockClear();
      const { data, error } = await importOverlayScene(file);
      expect(data).toBeNull();
      expect(error).toBeString();
      expect(deleted).toEqual([NEW_SCENE, NEW_WIDGET]);
      expect(track.mock.calls.filter(([event]) => event === "action_failed")).toEqual([
        ["action_failed", { area: "overlays", error_code: "unknown" }],
      ]);
    },
  );
});
