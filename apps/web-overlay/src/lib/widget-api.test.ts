import { beforeEach, describe, expect, mock, test } from "bun:test";

/**
 * The widget API rate limiter was a plain Map keyed by any token string an
 * unauthenticated caller sent, so junk tokens grew memory without limit. Only
 * tokens in the real subscriber_token format may reach it now.
 */

const TIMEOUT = { code: "57014", message: "statement timeout" };
let sceneError: unknown = null;
let twitchLinkError: unknown = null;

// A scene with one custom widget and one built-in item, for the widget's own token.
const SCENE = { id: "1111aaaa-1111-4111-8111-111111111111", user_id: "u1", subscriber_token: "d".repeat(64) };
const WIDGET_ITEM = "3333bbbb-3333-4333-8333-333333333333";
const CLOCK_ITEM = "4444cccc-4444-4444-8444-444444444444";
const OTHER_SCENE = "5555dddd-5555-4555-8555-555555555555";
let itemLookups: { itemId: string; sceneId: string }[] = [];
let sceneLookupsById: string[] = [];

mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchUserIdByUserId: async () => {
    if (twitchLinkError) throw twitchLinkError;
    return "123";
  },
}));
// Spread the real exports: bun shares module mocks across test files, so a
// mock with only these functions breaks later files that import others.
const realOverlayQueries = await import("@repo/supabase/queries/overlays/overlays");
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlayQueries,
  getOverlaySceneBySubscriberToken: async (_client: unknown, token: string) =>
    sceneError
      ? { data: null, error: sceneError }
      : { data: token.startsWith("d") ? { id: SCENE.id, user_id: "u1" } : null, error: null },
  getOverlaySceneWidgetAuth: async (_client: unknown, sceneId: string) => {
    sceneLookupsById.push(sceneId);
    return sceneError ? { data: null, error: sceneError } : { data: sceneId === SCENE.id ? SCENE : null, error: null };
  },
  getOverlayItemWidgetAuth: async (_client: unknown, itemId: string, sceneId: string) => {
    itemLookups.push({ itemId, sceneId });
    if (sceneError) return { data: null, error: sceneError };
    const type = itemId === WIDGET_ITEM ? "custom_widget" : itemId === CLOCK_ITEM ? "clock" : null;
    return { data: type && sceneId === SCENE.id ? { id: itemId, type, scene: SCENE } : null, error: null };
  },
}));

const {
  broadcasterIdForToken,
  isPlausibleToken,
  isRateLimited,
  isUsersLookupLimited,
  isWidgetApiToken,
  resolveWidgetApiToken,
  takeUsersHelixBudget,
  userIdForToken,
} = await import("./widget-api");
const { deriveWidgetSessionToken } = await import("@repo/schemas/widgets/session-token");

/** The token the page hands a widget, as the page derives it. */
async function widgetToken(itemId: string | null, sceneToken = SCENE.subscriber_token, sceneId = SCENE.id) {
  const derived = await deriveWidgetSessionToken(sceneToken, sceneId, itemId);
  if (!derived) throw new Error("no token");
  return derived;
}

const token = (fill: string) => fill.repeat(64);

describe("broadcasterIdForToken", () => {
  beforeEach(() => {
    sceneError = null;
    twitchLinkError = null;
  });

  test("the channel behind the token, or null for a token without a scene", async () => {
    expect(await broadcasterIdForToken(token("d"))).toBe("123");
    expect(await broadcasterIdForToken(token("e"))).toBeNull();
  });

  test("a failed lookup throws instead of looking like an unknown token", async () => {
    sceneError = TIMEOUT;
    await expect(broadcasterIdForToken(token("d"))).rejects.toMatchObject({ code: "57014" });
    sceneError = null;
    twitchLinkError = TIMEOUT;
    await expect(broadcasterIdForToken(token("d"))).rejects.toMatchObject({ code: "57014" });
  });
});

describe("resolveWidgetApiToken", () => {
  beforeEach(() => {
    sceneError = null;
    twitchLinkError = null;
    itemLookups = [];
    sceneLookupsById = [];
  });

  test("the scene's own token reaches every item of its scene", async () => {
    expect(await resolveWidgetApiToken(token("d"))).toEqual({ sceneId: SCENE.id, userId: "u1" });
    expect(await resolveWidgetApiToken(token("e"))).toBeNull();
  });

  test("a widget's token speaks for the scene owner and names its one item", async () => {
    expect(await resolveWidgetApiToken(await widgetToken(WIDGET_ITEM))).toEqual({
      sceneId: SCENE.id,
      userId: "u1",
      onlyItemId: WIDGET_ITEM,
    });
    expect(itemLookups).toEqual([{ itemId: WIDGET_ITEM, sceneId: SCENE.id }]);
    expect(await userIdForToken(await widgetToken(WIDGET_ITEM))).toBe("u1");
    expect(await broadcasterIdForToken(await widgetToken(WIDGET_ITEM))).toBe("123");
  });

  test("a widget that isn't placed yet gets the owner and no item", async () => {
    expect(await resolveWidgetApiToken(await widgetToken(null))).toEqual({
      sceneId: SCENE.id,
      userId: "u1",
      onlyItemId: null,
    });
    expect(sceneLookupsById).toEqual([SCENE.id]);
  });

  test("a widget token made from an earlier scene token no longer works", async () => {
    const stale = "9".repeat(64);
    expect(await resolveWidgetApiToken(await widgetToken(WIDGET_ITEM, stale))).toBeNull();
    expect(await resolveWidgetApiToken(await widgetToken(null, stale))).toBeNull();
  });

  test("a token moved to another item or scene is refused", async () => {
    const genuine = await widgetToken(WIDGET_ITEM);
    expect(await resolveWidgetApiToken(genuine.replace(WIDGET_ITEM, CLOCK_ITEM))).toBeNull();
    expect(await resolveWidgetApiToken(genuine.replace(WIDGET_ITEM, "-"))).toBeNull();
    expect(await resolveWidgetApiToken(genuine.replace(SCENE.id, OTHER_SCENE))).toBeNull();
  });

  test("an item that is gone, or isn't a custom widget, has no token", async () => {
    const gone = "6666eeee-6666-4666-8666-666666666666";
    expect(await resolveWidgetApiToken(await widgetToken(gone))).toBeNull();
    expect(await resolveWidgetApiToken(await widgetToken(CLOCK_ITEM))).toBeNull();
    expect(await resolveWidgetApiToken(await widgetToken(null, SCENE.subscriber_token, OTHER_SCENE))).toBeNull();
  });

  test("a failed lookup throws instead of looking like an unknown token", async () => {
    sceneError = TIMEOUT;
    await expect(resolveWidgetApiToken(await widgetToken(WIDGET_ITEM))).rejects.toMatchObject({ code: "57014" });
    await expect(resolveWidgetApiToken(await widgetToken(null))).rejects.toMatchObject({ code: "57014" });
  });

  test("anything in neither format is refused without a lookup", async () => {
    for (const value of ["", "not-a-token", `swi.${SCENE.id}.${WIDGET_ITEM}.short`, token("A")]) {
      expect(await resolveWidgetApiToken(value)).toBeNull();
    }
    expect(itemLookups).toEqual([]);
    expect(sceneLookupsById).toEqual([]);
  });
});

describe("isWidgetApiToken", () => {
  test("accepts a scene token and a widget token, nothing else", async () => {
    expect(isWidgetApiToken(token("a"))).toBe(true);
    expect(isWidgetApiToken(await widgetToken(WIDGET_ITEM))).toBe(true);
    expect(isWidgetApiToken(await widgetToken(null))).toBe(true);
    for (const value of [undefined, null, 42, "", "abc", token("A"), `${await widgetToken(WIDGET_ITEM)}0`, "x".repeat(1_000_000)]) {
      expect(isWidgetApiToken(value)).toBe(false);
    }
  });

  test("a widget token is not a scene token", async () => {
    expect(isPlausibleToken(await widgetToken(WIDGET_ITEM))).toBe(false);
  });
});

describe("isPlausibleToken", () => {
  test("accepts 64 lowercase hex, the subscriber_token format", () => {
    expect(isPlausibleToken("0123456789abcdef".repeat(4))).toBe(true);
  });

  test("rejects everything else, including huge strings", () => {
    for (const value of [undefined, null, 42, "", "abc", token("A"), token("g"), token("a") + "0", "x".repeat(1_000_000)]) {
      expect(isPlausibleToken(value)).toBe(false);
    }
  });
});

describe("isRateLimited", () => {
  test("an implausible token is refused without being counted", () => {
    expect(isRateLimited("not-a-token")).toBe(true);
  });

  test("allows 60 requests a minute per token, then limits", () => {
    const t = token("b");
    for (let i = 0; i < 60; i++) expect(isRateLimited(t)).toBe(false);
    expect(isRateLimited(t)).toBe(true);
    expect(isRateLimited(token("c"))).toBe(false);
  });

  test("a widget token has the same budget, counted on its own", async () => {
    const t = await widgetToken(WIDGET_ITEM);
    for (let i = 0; i < 60; i++) expect(isRateLimited(t)).toBe(false);
    expect(isRateLimited(t)).toBe(true);
    expect(isRateLimited(await widgetToken(null))).toBe(false);
  });
});

describe("isUsersLookupLimited", () => {
  test("allows 60 user lookups a minute per channel, whatever token they came in on", () => {
    for (let i = 0; i < 60; i++) expect(isUsersLookupLimited("111")).toBe(false);
    expect(isUsersLookupLimited("111")).toBe(true);
    expect(isUsersLookupLimited("222")).toBe(false);
  });
});

describe("takeUsersHelixBudget", () => {
  test("hands out 120 Helix batches a minute for the whole instance, then refuses", () => {
    for (let i = 0; i < 120; i++) expect(takeUsersHelixBudget()).toBe(true);
    expect(takeUsersHelixBudget()).toBe(false);
  });
});
