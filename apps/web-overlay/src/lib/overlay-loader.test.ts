import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { LEGACY_SLUG_CUTOFF } from "@repo/supabase/overlay-slug";

type Row = Record<string, unknown>;

const SCENE_ID = "11111111-1111-4111-8111-111111111111";
const SLUG = "main-abcdefgh01234567";
const CLIPS_ID = "22222222-2222-4222-8222-222222222222";

function sceneRow(overrides: Row = {}): Row {
  return {
    id: SCENE_ID,
    user_id: "33333333-3333-4333-8333-333333333333",
    name: "Main",
    slug: SLUG,
    subscriber_token: "a".repeat(64),
    width: 1920,
    height: 1080,
    render_mode: "obs",
    is_active: true,
    is_favourite: true,
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    ...overrides,
  };
}

function itemRow(id: string, overrides: Row = {}): Row {
  return { id, scene_id: SCENE_ID, type: "text_widget", is_visible: true, z_index: 0, config: {}, ...overrides };
}

let tables: Record<string, Row[]>;
let queryError: { table: string; message: string } | null;
let queries: string[];
let ip: string | null;
/** Who our proxy says is calling: one of Cloudflare's servers, or a visitor that came straight to us. */
let caller: string;
let reported: string[];
let liveStates: Row[];

/** The few PostgREST calls the loader's queries make, answered from `tables`. */
function from(table: string) {
  let columns = "*";
  const filters: Array<[string, unknown]> = [];
  let after: [string, string] | null = null;
  let orderBy: string | null = null;
  let max = Number.POSITIVE_INFINITY;
  const run = () => {
    queries.push(table);
    if (queryError?.table === table) return { data: null, error: { message: queryError.message } };
    const names = columns.split(",").map((name) => name.trim());
    const data = (tables[table] ?? [])
      .filter((row) => filters.every(([column, value]) => row[column] === value))
      .filter((row) => !after || String(row[after[0]]) > after[1])
      .sort((a, b) => (orderBy ? String(a[orderBy]).localeCompare(String(b[orderBy])) : 0))
      .slice(0, max)
      .map((row) => (columns === "*" ? row : Object.fromEntries(names.map((name) => [name, row[name]]))));
    return { data, error: null };
  };
  const query = {
    select(list: string) {
      columns = list;
      return query;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return query;
    },
    gt(column: string, value: string) {
      after = [column, value];
      return query;
    },
    order(column: string) {
      orderBy = column;
      return query;
    },
    limit: async (count: number) => {
      max = count;
      return run();
    },
    maybeSingle: async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    },
  };
  return query;
}

const real = {
  admin: { ...(await import("@repo/supabase/next/admin")) },
  sentry: { ...(await import("@repo/sentry")) },
  headers: { ...(await import("next/headers")) },
};
mock.module("@repo/supabase/next/admin", () => ({ ...real.admin, supabaseAdmin: { from, rpc: async () => ({ data: liveStates, error: null }) } }));
mock.module("@repo/sentry", () => ({
  ...real.sentry,
  reportError: (_error: unknown, tag: string) => reported.push(tag),
}));
mock.module("next/headers", () => ({
  ...real.headers,
  headers: async () => new Headers({ "x-forwarded-for": caller, ...(ip ? { "cf-connecting-ip": ip } : {}) }),
}));
afterAll(() => {
  mock.module("@repo/supabase/next/admin", () => real.admin);
  mock.module("@repo/sentry", () => real.sentry);
  mock.module("next/headers", () => real.headers);
});

const { loadOverlayBySubscriberToken, loadOverlaySceneByOverlayId } = await import("./overlay-loader");

beforeEach(() => {
  tables = { overlay_scenes: [sceneRow()], overlay_items: [] };
  queryError = null;
  queries = [];
  ip = null;
  caller = "172.68.10.20";
  reported = [];
  liveStates = [];
});

afterEach(() => {
  setSystemTime();
});

describe("which URL loads an overlay", () => {
  test("the current slug of an active overlay loads it", async () => {
    expect(await loadOverlaySceneByOverlayId(SLUG)).toMatchObject({ ok: true, scene: { id: SCENE_ID } });
  });

  test("the scene id does not load the overlay", async () => {
    expect(await loadOverlaySceneByOverlayId(SCENE_ID)).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
  });

  test("an inactive overlay does not load by slug or by scene id", async () => {
    tables.overlay_scenes = [sceneRow({ is_active: false })];
    expect(await loadOverlaySceneByOverlayId(SLUG)).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
    expect(await loadOverlaySceneByOverlayId(SCENE_ID)).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
  });

  test("a blank or oversized segment is answered without a query", async () => {
    expect(await loadOverlaySceneByOverlayId(" ")).toMatchObject({ ok: false, code: "MISSING_LOOKUP" });
    expect(await loadOverlaySceneByOverlayId("%20")).toMatchObject({ ok: false, code: "MISSING_LOOKUP" });
    expect(await loadOverlaySceneByOverlayId("a".repeat(513))).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
    expect(queries).toEqual([]);
  });

  test("a legacy slug loads until the cutoff and not after it", async () => {
    tables.overlay_scenes = [sceneRow({ slug: "main-ab12cd" })];
    setSystemTime(new Date(LEGACY_SLUG_CUTOFF.getTime() - 1));
    expect((await loadOverlaySceneByOverlayId("main-ab12cd")).ok).toBe(true);

    queries = [];
    setSystemTime(LEGACY_SLUG_CUTOFF);
    expect(await loadOverlaySceneByOverlayId("main-ab12cd")).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
    expect(queries).toEqual([]);
  });

  test("the scene carries what the page renders with, not every column", async () => {
    const result = await loadOverlaySceneByOverlayId(SLUG);
    if (!result.ok) throw new Error(result.code);
    const { is_favourite: _unused, ...rendered } = sceneRow();
    expect(result.scene as Row).toEqual(rendered);
  });
});

describe("miss limit", () => {
  async function miss(times: number, overlayId = "nope-abcdefgh01234567") {
    for (let i = 0; i < times; i++) await loadOverlaySceneByOverlayId(overlayId);
  }

  test("after 30 misses an address gets not found without a query, others still load", async () => {
    ip = "192.0.2.1";
    await miss(29);
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(true);
    await miss(1);

    queries = [];
    expect(await loadOverlaySceneByOverlayId(SLUG)).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
    expect(queries).toEqual([]);

    ip = "192.0.2.2";
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(true);
  });

  test("without Cloudflare it counts the address our proxy saw", async () => {
    caller = "198.51.100.7";
    for (let i = 0; i < 30; i++) {
      ip = `192.0.2.${100 + i}`;
      await miss(1);
    }
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(false);

    caller = "198.51.100.8";
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(true);
  });

  test("scene ids and retired slugs count as misses", async () => {
    ip = "192.0.2.3";
    await miss(30, SCENE_ID);
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(false);

    setSystemTime(LEGACY_SLUG_CUTOFF);
    ip = "192.0.2.4";
    await miss(30, "main-ab12cd");
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(false);
  });

  test("a database error is reported and is not a miss", async () => {
    ip = "192.0.2.5";
    queryError = { table: "overlay_scenes", message: "connection refused" };
    const failed = await loadOverlaySceneByOverlayId(SLUG);
    expect(failed).toMatchObject({ ok: false, code: "DATABASE_ERROR" });
    expect(JSON.stringify(failed)).not.toContain("connection refused");
    await miss(30);
    expect(reported).toHaveLength(31);

    queryError = null;
    expect((await loadOverlaySceneByOverlayId(SLUG)).ok).toBe(true);
  });
});

describe("items", () => {
  async function loadItems() {
    const result = await loadOverlaySceneByOverlayId(SLUG);
    if (!result.ok) throw new Error(result.code);
    return result.items;
  }

  test("a failed items read is a database error", async () => {
    queryError = { table: "overlay_items", message: "timeout" };
    expect(await loadOverlaySceneByOverlayId(SLUG)).toMatchObject({ ok: false, code: "DATABASE_ERROR" });
    expect(reported).toHaveLength(1);
  });

  test("a big overlay is read in pages and comes back whole, bottom layer first", async () => {
    tables.overlay_items = Array.from({ length: 120 }, (_, i) => itemRow(`item-${String(i).padStart(3, "0")}`, { z_index: 120 - i }));
    const items = await loadItems();
    expect(items).toHaveLength(120);
    expect(items.map((item) => item.z_index)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    expect(queries.filter((table) => table === "overlay_items")).toHaveLength(3);
  });

  test("an overlay past 4 MB of item settings doesn't load, and the read stops there", async () => {
    const megabyte = { text: "é".repeat(512 * 1024) };
    tables.overlay_items = Array.from({ length: 3 }, (_, i) => itemRow(`big-${i}`, { config: megabyte }));
    expect((await loadItems()).map((item) => item.id)).toEqual(["big-0", "big-1", "big-2"]);

    queries = [];
    tables.overlay_items = Array.from({ length: 200 }, (_, i) => itemRow(`big-${String(i).padStart(3, "0")}`, { config: i < 4 ? megabyte : {} }));
    expect(await loadOverlaySceneByOverlayId(SLUG)).toMatchObject({ ok: false, code: "OVERLAY_TOO_LARGE" });
    expect(queries.filter((table) => table === "overlay_items")).toHaveLength(1);
    expect(reported).toEqual([]);
  });

  test("a workflow can show an element the design hides, and hide one it shows", async () => {
    const live = (itemId: string, visible: boolean) => ({ itemId, sceneId: SCENE_ID, revision: 1, visible, text: null, timer: null });
    const ids = ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"] as const;
    tables.overlay_items = [itemRow(ids[0], { is_visible: false }), itemRow(ids[1])];
    liveStates = [live(ids[0], true), live(ids[1], false)];
    expect((await loadItems()).map((item) => item.id)).toEqual([ids[0]]);
  });

  test("the open page loads the same overlay by its subscriber token, only while it is active", async () => {
    const token = "a".repeat(64);
    expect(await loadOverlayBySubscriberToken(token)).toMatchObject({ ok: true, scene: { id: SCENE_ID } });
    expect(await loadOverlayBySubscriberToken("b".repeat(64))).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
    tables.overlay_scenes = [sceneRow({ is_active: false })];
    expect(await loadOverlayBySubscriberToken(token)).toMatchObject({ ok: false, code: "SCENE_NOT_FOUND" });
  });

  test("hidden items are left out", async () => {
    tables.overlay_items = [itemRow("shown"), itemRow("hidden", { is_visible: false })];
    expect((await loadItems()).map((item) => item.id)).toEqual(["shown"]);
  });

  test("clip fields are merged into their clips widget in stack order", async () => {
    const layout = { x: 1, y: 2, w: 30, h: 40, fontSize: 18 };
    const field = (id: string, config: Row, overrides: Row = {}) =>
      itemRow(id, { type: "clip_display_field", config: { parentClipItemId: CLIPS_ID, ...config }, ...overrides });
    tables.overlay_items = [
      itemRow(CLIPS_ID, { type: "clips_widget", config: { sort: "random" } }),
      field("game", { fieldKey: "game", stackOrder: 2, isLayoutLocked: true }),
      field("title", { fieldKey: "title", stackOrder: 1, layout }),
      field("creator", { fieldKey: "creator", stackOrder: 0 }, { is_visible: false }),
    ];

    const items = await loadItems();
    expect(items.map((item) => item.id)).toEqual([CLIPS_ID]);
    const config = items[0]?.config as Row;
    expect(config).toMatchObject({
      sort: "random",
      displayFields: { title: true, game: true, creator: false },
      displayFieldLayouts: { title: layout },
      displayFieldLocks: { title: false, game: true },
    });
    expect((config.displayFieldOrder as string[]).slice(0, 2)).toEqual(["title", "game"]);
  });
});
