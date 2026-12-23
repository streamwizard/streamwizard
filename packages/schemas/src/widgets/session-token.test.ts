import { describe, expect, test } from "bun:test";
import { deriveWidgetSessionToken, isWidgetSessionTokenOf, parseWidgetSessionToken } from "./session-token";

const SCENE_TOKEN = "a1".repeat(32);
const OTHER_SCENE_TOKEN = "b2".repeat(32);
const SCENE = "1111aaaa-1111-4111-8111-111111111111";
const OTHER_SCENE = "55555555-5555-4555-8555-555555555555";
const ITEM = "3333bbbb-3333-4333-8333-333333333333";
const OTHER_ITEM = "44444444-4444-4444-8444-444444444444";
/** Worked out with node:crypto's createHmac, not with the code under test. */
const KNOWN_MAC = "e9adebaf37b635a7921c6b5b5cbb1db7efebab01b081ffe003be010dd002f77f";

async function derived(sceneToken = SCENE_TOKEN, sceneId = SCENE, itemId: string | null = ITEM) {
  const token = await deriveWidgetSessionToken(sceneToken, sceneId, itemId);
  if (!token) throw new Error("no token");
  return token;
}

async function genuine(token: string, sceneToken = SCENE_TOKEN) {
  const parts = parseWidgetSessionToken(token);
  return parts !== null && (await isWidgetSessionTokenOf(parts, sceneToken));
}

describe("deriveWidgetSessionToken", () => {
  test("names the scene and the item, and never contains the scene token", async () => {
    const token = await derived();
    expect(token).toMatch(new RegExp(`^swi\\.${SCENE}\\.${ITEM}\\.[0-9a-f]{64}$`));
    expect(token).not.toContain(SCENE_TOKEN);
    expect(parseWidgetSessionToken(token)).toMatchObject({ sceneId: SCENE, itemId: ITEM });
  });

  test("is the same every time for the same scene token, scene and item", async () => {
    expect(await derived()).toBe(await derived());
    // HMAC-SHA-256 with the scene token as key; a known answer, so the browser and the server can't drift apart.
    expect(await derived()).toBe(`swi.${SCENE}.${ITEM}.${KNOWN_MAC}`);
  });

  test("differs per item, per scene and per scene token", async () => {
    const tokens = new Set([
      await derived(),
      await derived(SCENE_TOKEN, SCENE, OTHER_ITEM),
      await derived(SCENE_TOKEN, SCENE, null),
      await derived(SCENE_TOKEN, OTHER_SCENE, ITEM),
      await derived(OTHER_SCENE_TOKEN, SCENE, ITEM),
    ]);
    expect(tokens.size).toBe(5);
  });

  test("a widget that isn't placed yet gets a token without an item", async () => {
    expect(parseWidgetSessionToken(await derived(SCENE_TOKEN, SCENE, null))).toMatchObject({ sceneId: SCENE, itemId: null });
  });

  test("gives nothing for input that isn't a scene token or an id", async () => {
    expect(await deriveWidgetSessionToken("", SCENE, ITEM)).toBeNull();
    expect(await deriveWidgetSessionToken(SCENE_TOKEN.toUpperCase(), SCENE, ITEM)).toBeNull();
    expect(await deriveWidgetSessionToken(SCENE_TOKEN, "not-an-id", ITEM)).toBeNull();
    expect(await deriveWidgetSessionToken(SCENE_TOKEN, SCENE, "not-an-id")).toBeNull();
    expect(await deriveWidgetSessionToken(SCENE_TOKEN, SCENE, ITEM.toUpperCase())).toBeNull();
  });
});

describe("isWidgetSessionTokenOf", () => {
  test("accepts a token derived from the scene's current token", async () => {
    expect(await genuine(await derived())).toBe(true);
    expect(await genuine(await derived(SCENE_TOKEN, SCENE, null))).toBe(true);
  });

  test("refuses it once the scene token has changed", async () => {
    expect(await genuine(await derived(), OTHER_SCENE_TOKEN)).toBe(false);
  });

  test("refuses a token moved to another item or scene", async () => {
    const token = await derived();
    expect(await genuine(token.replace(ITEM, OTHER_ITEM))).toBe(false);
    expect(await genuine(token.replace(ITEM, "-"))).toBe(false);
    expect(await genuine(token.replace(SCENE, OTHER_SCENE))).toBe(false);
  });

  test("refuses a changed or made-up signature", async () => {
    const token = await derived();
    const last = token.at(-1) === "0" ? "1" : "0";
    expect(await genuine(token.slice(0, -1) + last)).toBe(false);
    expect(await genuine(`swi.${SCENE}.${ITEM}.${"0".repeat(64)}`)).toBe(false);
  });

  test("the scene token itself is not a widget token", async () => {
    expect(parseWidgetSessionToken(SCENE_TOKEN)).toBeNull();
  });
});

describe("parseWidgetSessionToken", () => {
  test("refuses everything that isn't in the token's shape", async () => {
    const token = await derived();
    for (const value of [
      undefined,
      null,
      42,
      "",
      "swi",
      token.toUpperCase(),
      token.replace("swi.", "swx."),
      `${token}.extra`,
      `${token}0`,
      token.replace(SCENE, SCENE.toUpperCase()),
      token.replace(ITEM, ""),
      `swi.${SCENE}.${ITEM}.${"g".repeat(64)}`,
      "x".repeat(1_000_000),
    ]) {
      expect(parseWidgetSessionToken(value)).toBeNull();
    }
  });
});
