import { beforeEach, describe, expect, mock, test } from "bun:test";

const TOKEN = "c".repeat(64);
const SCENE = { id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222" };
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
let lookups = 0;
let sceneError: unknown;
let itemError: unknown;

mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: {} }));
// Spread the real exports: bun shares module mocks across test files, so a
// mock with only these functions breaks later files that import others.
const realOverlayQueries = await import("@repo/supabase/queries/overlays/overlays");
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlayQueries,
  getOverlaySceneBySubscriberToken: async (_client: unknown, token: string) => {
    lookups++;
    return sceneError ? { data: null, error: sceneError } : { data: token === TOKEN ? SCENE : null, error: null };
  },
  getOverlayItemById: async (_client: unknown, itemId: string, sceneId: string) => {
    if (itemError) return { data: null, error: itemError };
    return itemId === ITEM_ID && sceneId === SCENE.id
      ? { data: { type: "custom_widget", config: { widget_id: "w" } }, error: null }
      : { data: null, error: { code: "PGRST116" } };
  },
}));

const { resolveOverlayItem } = await import("./overlay-item-auth");

describe("resolveOverlayItem", () => {
  beforeEach(() => {
    sceneError = null;
    itemError = null;
  });

  test("a failed lookup throws instead of answering not found", async () => {
    sceneError = { code: "57014", message: "statement timeout" };
    await expect(resolveOverlayItem(TOKEN, ITEM_ID)).rejects.toMatchObject({ code: "57014" });
    sceneError = null;
    itemError = { code: "57014", message: "statement timeout" };
    await expect(resolveOverlayItem(TOKEN, ITEM_ID)).rejects.toMatchObject({ code: "57014" });
  });

  test("owner and config come from the scene behind the token", async () => {
    expect(await resolveOverlayItem(TOKEN, ITEM_ID)).toEqual({
      userId: SCENE.user_id,
      type: "custom_widget",
      config: { widget_id: "w" },
    });
  });

  test("malformed input never reaches the database", async () => {
    lookups = 0;
    expect(await resolveOverlayItem("x", ITEM_ID)).toBeNull();
    expect(await resolveOverlayItem(TOKEN, "not-a-uuid")).toBeNull();
    expect(await resolveOverlayItem(SCENE.user_id, ITEM_ID)).toBeNull();
    expect(lookups).toBe(0);
  });

  test("a widget's own token is no credential for the overlay's server actions", async () => {
    const { deriveWidgetSessionToken } = await import("@repo/schemas/widgets/session-token");
    const widgetToken = await deriveWidgetSessionToken(TOKEN, SCENE.id, ITEM_ID);
    expect(widgetToken).toBeString();
    lookups = 0;
    expect(await resolveOverlayItem(widgetToken, ITEM_ID)).toBeNull();
    expect(lookups).toBe(0);
  });

  test("an item from another scene is not found", async () => {
    expect(await resolveOverlayItem(TOKEN, "44444444-4444-4444-8444-444444444444")).toBeNull();
  });
});
