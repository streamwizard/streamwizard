import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

/**
 * /api/widgets/state is called by sandboxed widget code with the widget's own
 * token, which reaches that widget's item only, and by the overlay page with
 * the scene's subscriber token. The body is size-capped and parsed before any
 * lookup, the item id must be a UUID, the token shares the widget API rate
 * limit, and a failed query answers with a generic message.
 */

const SCENE = { id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222" };
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const INSTANCE_ID = "44444444-4444-4444-8444-444444444444";
/** A second custom widget in the same scene. */
const OTHER_ITEM_ID = "55555555-5555-4555-8555-555555555555";
const WIDGET_ID = "66666666-6666-4666-8666-666666666666";
const SCENE_TOKEN = "ab".repeat(32);

let tokenCounter = 0;
/** A fresh token per test, so the per-token rate limit doesn't carry over. */
function freshToken() {
  tokenCounter++;
  return tokenCounter.toString(16).padStart(64, "0");
}

let sceneLookups: string[];
let updates: { instanceId: string; state: unknown }[];
/** The item's row in overlay_widget_instances; null for a widget that never saved anything. */
let instance: { id: string; widget_state: unknown } | null;
/** The owner's widget on the item; null for an item without one. */
let placedWidget: { id: string } | null;
let inserts: unknown[];
let sceneError: { message: string } | null;
let itemError: Error | null;
let updateError: { message: string } | null;
let reported: string[];

mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Spread the real exports: bun shares module mocks across test files, so a
// mock with only these functions breaks later files that import others.
const realOverlayQueries = await import("@repo/supabase/queries/overlays/overlays");
const realWidgetQueries = await import("@repo/supabase/queries/overlays/widgets");
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlayQueries,
  getOverlaySceneBySubscriberToken: async (_client: unknown, token: string) => {
    sceneLookups.push(token);
    return sceneError ? { data: null, error: sceneError } : { data: SCENE, error: null };
  },
  overlayItemBelongsToScene: async (_client: unknown, itemId: string, sceneId: string) => {
    if (itemError) throw itemError;
    return (itemId === ITEM_ID || itemId === OTHER_ITEM_ID) && sceneId === SCENE.id;
  },
  getOverlaySceneWidgetAuth: async (_client: unknown, sceneId: string) => ({
    data: sceneId === SCENE.id ? { ...SCENE, subscriber_token: SCENE_TOKEN } : null,
    error: null,
  }),
  getOverlayItemWidgetAuth: async (_client: unknown, itemId: string, sceneId: string) => ({
    data:
      (itemId === ITEM_ID || itemId === OTHER_ITEM_ID) && sceneId === SCENE.id
        ? { id: itemId, type: "custom_widget", scene: { ...SCENE, subscriber_token: SCENE_TOKEN } }
        : null,
    error: null,
  }),
}));
mock.module("@repo/supabase/queries/overlays/widgets", () => ({
  ...realWidgetQueries,
  selectWidgetInstanceStateByItem: async () => ({ data: instance, error: null }),
  selectPlacedWidget: async (_client: unknown, itemId: string, scene: { sceneId: string; userId: string }) => ({
    data: itemId === ITEM_ID && scene.sceneId === SCENE.id && scene.userId === SCENE.user_id ? placedWidget : null,
    error: null,
  }),
  insertWidgetInstanceState: async (_client: unknown, row: { widget_state: unknown }) => {
    inserts.push(row);
    if (!updateError) instance = { id: INSTANCE_ID, widget_state: row.widget_state };
    return { error: updateError };
  },
  updateWidgetInstanceState: async (_client: unknown, instanceId: string, state: unknown) => {
    updates.push({ instanceId, state });
    return { error: updateError };
  },
}));

const { GET, POST } = await import("./route");
const { deriveWidgetSessionToken } = await import("@repo/schemas/widgets/session-token");

/** The token the page hands the widget placed as `itemId`. */
async function widgetToken(itemId: string | null, sceneToken = SCENE_TOKEN) {
  const derived = await deriveWidgetSessionToken(sceneToken, SCENE.id, itemId);
  if (!derived) throw new Error("no token");
  return derived;
}
const { MAX_WIDGET_STATE_BODY_BYTES, MAX_WIDGET_STATE_BYTES } = await import("@/schemas/widget-state");

const URL_BASE = "https://overlay.test/api/widgets/state";

function post(body: string, token = freshToken()) {
  return POST(
    new NextRequest(URL_BASE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
    })
  );
}

function get(itemId: string, token = freshToken()) {
  return GET(
    new NextRequest(`${URL_BASE}?itemId=${encodeURIComponent(itemId)}`, {
      headers: { authorization: `Bearer ${token}` },
    })
  );
}

beforeEach(() => {
  sceneLookups = [];
  updates = [];
  inserts = [];
  instance = { id: INSTANCE_ID, widget_state: { deaths: 3 } };
  placedWidget = { id: WIDGET_ID };
  sceneError = null;
  itemError = null;
  updateError = null;
  reported = [];
});

describe("POST /api/widgets/state", () => {
  test("stores a valid state object", async () => {
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state: { deaths: 4, names: ["a"] } }));
    expect(res.status).toBe(200);
    expect(updates).toEqual([{ instanceId: INSTANCE_ID, state: { deaths: 4, names: ["a"] } }]);
  });

  test("refuses a body over the cap before parsing or looking anything up", async () => {
    const res = await post("x".repeat(MAX_WIDGET_STATE_BODY_BYTES + 1));
    expect(res.status).toBe(413);
    expect(sceneLookups).toEqual([]);
  });

  test("refuses a state over the serialized cap", async () => {
    const state = { blob: "x".repeat(MAX_WIDGET_STATE_BYTES) };
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state }));
    expect(res.status).toBe(413);
    expect(updates).toEqual([]);
  });

  test("refuses invalid JSON, including a bare null", async () => {
    expect((await post("{not json")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
  });

  test("refuses a bad item id or state shape without a lookup", async () => {
    const bad = [
      { itemId: "not-a-uuid", state: {} },
      { itemId: ITEM_ID },
      { itemId: ITEM_ID, state: null },
      { itemId: ITEM_ID, state: [1, 2] },
      { itemId: ITEM_ID, state: "text" },
      { itemId: ITEM_ID, state: { ["k".repeat(65)]: 1 } },
      { state: {} },
    ];
    for (const body of bad) {
      const res = await post(JSON.stringify(body));
      expect(res.status).toBe(400);
    }
    expect(sceneLookups).toEqual([]);
    expect(updates).toEqual([]);
  });

  test("stores only the parsed fields", async () => {
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state: { a: 1 }, extra: "ignored" }));
    expect(res.status).toBe(200);
    expect(updates[0]?.state).toEqual({ a: 1 });
  });

  test("answers 403 for a token in the wrong format", async () => {
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state: {} }), "not-a-token");
    expect(res.status).toBe(403);
    expect(sceneLookups).toEqual([]);
  });

  test("answers 429 once the token is over the shared limit", async () => {
    const token = freshToken();
    const body = JSON.stringify({ itemId: ITEM_ID, state: {} });
    for (let i = 0; i < 60; i++) expect((await post(body, token)).status).toBe(200);
    expect((await post(body, token)).status).toBe(429);
  });

  test("a missing, malformed or over-limit token is answered without reading the body", async () => {
    const spent = freshToken();
    const body = JSON.stringify({ itemId: ITEM_ID, state: {} });
    for (let i = 0; i < 60; i++) await post(body, spent);

    const cases: [authorization: string | null, status: number][] = [
      [null, 400],
      ["Bearer not-a-token", 403],
      [`Bearer ${spent}`, 429],
    ];
    for (const [authorization, status] of cases) {
      const request = new NextRequest(URL_BASE, {
        method: "POST",
        headers: authorization ? { authorization } : {},
        body: "x".repeat(MAX_WIDGET_STATE_BODY_BYTES + 1),
      });
      const read = spyOn(request, "text");
      expect((await POST(request)).status).toBe(status);
      expect(read).not.toHaveBeenCalled();
    }
  });

  test("a failed update returns a generic message and is reported", async () => {
    updateError = { message: 'relation "overlay_widget_instances" violates something' };
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state: { a: 1 } }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to save state" });
    expect(reported).toEqual(["widget-state.write"]);
  });

  test("an item outside the token's scene is refused", async () => {
    const res = await post(JSON.stringify({ itemId: INSTANCE_ID, state: {} }));
    expect(res.status).toBe(403);
    expect(updates).toEqual([]);
  });
});

test("an item that can't be looked up is an error for both, not a refusal, and nothing is saved", async () => {
  itemError = new Error("statement timeout");
  expect((await get(ITEM_ID)).status).toBe(500);
  expect((await post(JSON.stringify({ itemId: ITEM_ID, state: {} }))).status).toBe(500);
  expect(reported).toEqual(["widget-state.read", "widget-state.write"]);
  expect([updates, inserts]).toEqual([[], []]);
});

describe("GET /api/widgets/state", () => {
  test("returns the stored state", async () => {
    const res = await get(ITEM_ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: { deaths: 3 } });
  });

  test("refuses a non-UUID item id without a lookup", async () => {
    const res = await get("temp-123");
    expect(res.status).toBe(400);
    expect(sceneLookups).toEqual([]);
  });

  test("a failed lookup returns a generic message and is reported", async () => {
    sceneError = { message: "connection refused" };
    const res = await get(ITEM_ID);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to read state" });
    expect(reported).toEqual(["widget-state.read"]);
  });

  test("answers 429 once the token is over the shared limit", async () => {
    const token = freshToken();
    for (let i = 0; i < 60; i++) expect((await get(ITEM_ID, token)).status).toBe(200);
    expect((await get(ITEM_ID, token)).status).toBe(429);
  });
});

describe("a placed widget that never saved anything", () => {
  beforeEach(() => {
    instance = null;
  });

  test("starts with an empty state, and its first save works", async () => {
    const token = await widgetToken(ITEM_ID);
    const first = await get(ITEM_ID, token);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ state: {} });

    expect((await post(JSON.stringify({ itemId: ITEM_ID, state: { deaths: 1 } }), token)).status).toBe(200);
    expect(inserts).toEqual([
      { overlay_item_id: ITEM_ID, widget_id: WIDGET_ID, user_id: SCENE.user_id, widget_state: { deaths: 1 } },
    ]);
    expect(await (await get(ITEM_ID, token)).json()).toEqual({ state: { deaths: 1 } });

    // From then on it has a row like any other.
    expect((await post(JSON.stringify({ itemId: ITEM_ID, state: { deaths: 2 } }), token)).status).toBe(200);
    expect(updates).toEqual([{ instanceId: INSTANCE_ID, state: { deaths: 2 } }]);
    expect(inserts).toHaveLength(1);
  });

  test("an item without a widget of the owner's has no state to save", async () => {
    placedWidget = null;
    expect((await post(JSON.stringify({ itemId: ITEM_ID, state: { a: 1 } }))).status).toBe(403);
    expect(inserts).toEqual([]);
  });

  test("an item outside the token's scene is still refused", async () => {
    expect((await get(INSTANCE_ID)).status).toBe(403);
    expect((await post(JSON.stringify({ itemId: INSTANCE_ID, state: {} }))).status).toBe(403);
    expect(inserts).toEqual([]);
  });

  test("a failed first save returns a generic message and is reported", async () => {
    updateError = { message: "connection reset" };
    const res = await post(JSON.stringify({ itemId: ITEM_ID, state: { a: 1 } }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to save state" });
    expect(reported).toEqual(["widget-state.write"]);
  });
});

describe("a widget's own token", () => {
  test("reads and writes the state of its own item", async () => {
    const token = await widgetToken(ITEM_ID);
    const read = await get(ITEM_ID, token);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ state: { deaths: 3 } });

    const written = await post(JSON.stringify({ itemId: ITEM_ID, state: { deaths: 4 } }), token);
    expect(written.status).toBe(200);
    expect(updates).toEqual([{ instanceId: INSTANCE_ID, state: { deaths: 4 } }]);
    // The scene is found by the id in the token, not by a scene token.
    expect(sceneLookups).toEqual([]);
  });

  test("doesn't reach another widget in the same scene", async () => {
    const token = await widgetToken(ITEM_ID);
    expect((await get(OTHER_ITEM_ID, token)).status).toBe(403);
    expect((await post(JSON.stringify({ itemId: OTHER_ITEM_ID, state: { deaths: 0 } }), token)).status).toBe(403);
    expect(updates).toEqual([]);
    // The overlay page's scene token still does.
    expect((await get(OTHER_ITEM_ID)).status).toBe(200);
  });

  test("has no item state before the widget is placed", async () => {
    const token = await widgetToken(null);
    expect((await get(ITEM_ID, token)).status).toBe(403);
    expect((await post(JSON.stringify({ itemId: ITEM_ID, state: {} }), token)).status).toBe(403);
    expect(updates).toEqual([]);
  });

  test("stops working when the scene token changes", async () => {
    const token = await widgetToken(ITEM_ID, "cd".repeat(32));
    expect((await get(ITEM_ID, token)).status).toBe(403);
    expect((await post(JSON.stringify({ itemId: ITEM_ID, state: {} }), token)).status).toBe(403);
    expect(updates).toEqual([]);
  });

  test("is refused when it was changed by hand", async () => {
    const token = await widgetToken(ITEM_ID);
    expect((await get(OTHER_ITEM_ID, token.replace(ITEM_ID, OTHER_ITEM_ID))).status).toBe(403);
    expect((await get(ITEM_ID, `${token.slice(0, -4)}0000`)).status).toBe(403);
  });
});
