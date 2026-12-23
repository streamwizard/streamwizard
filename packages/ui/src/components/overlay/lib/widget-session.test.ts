import { describe, expect, test } from "bun:test";
import { isWidgetSessionTokenOf, parseWidgetSessionToken } from "@repo/schemas/widgets/session-token";
import { widgetSessionFor } from "./widget-session";

const SCENE_TOKEN = "c3".repeat(32);
const SCENE = "1111aaaa-1111-4111-8111-111111111111";
const ITEM = "3333bbbb-3333-4333-8333-333333333333";

describe("widgetSessionFor", () => {
  test("a placed widget gets a token of its own, not the scene token", async () => {
    const session = await widgetSessionFor({ subscriberToken: SCENE_TOKEN, sceneId: SCENE, overlayItemId: ITEM });
    expect(session.overlayItemId).toBe(ITEM);
    expect(session.subscriberToken).not.toBe(SCENE_TOKEN);
    expect(JSON.stringify(session)).not.toContain(SCENE_TOKEN);

    const parts = parseWidgetSessionToken(session.subscriberToken);
    expect(parts).toMatchObject({ sceneId: SCENE, itemId: ITEM });
    expect(await isWidgetSessionTokenOf(parts!, SCENE_TOKEN)).toBe(true);
  });

  test("a widget that isn't saved yet gets a token without an item", async () => {
    const session = await widgetSessionFor({ subscriberToken: SCENE_TOKEN, sceneId: SCENE });
    expect(session.overlayItemId).toBeUndefined();
    expect(parseWidgetSessionToken(session.subscriberToken)).toMatchObject({ sceneId: SCENE, itemId: null });
  });

  test("without a scene, or with ids it can't use, the widget gets no token at all", async () => {
    for (const source of [
      {},
      { overlayItemId: ITEM },
      { subscriberToken: SCENE_TOKEN, overlayItemId: ITEM },
      { subscriberToken: SCENE_TOKEN, sceneId: "not-an-id", overlayItemId: ITEM },
      { subscriberToken: SCENE_TOKEN, sceneId: SCENE, overlayItemId: "not-an-id" },
      { subscriberToken: "not-a-scene-token", sceneId: SCENE, overlayItemId: ITEM },
    ]) {
      const session = await widgetSessionFor(source);
      expect(session.subscriberToken).toBeUndefined();
      expect(session.overlayItemId).toBe(source.overlayItemId);
    }
  });
});
