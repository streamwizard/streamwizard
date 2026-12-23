import { describe, expect, test } from "bun:test";
import { tokenizeChatMessage } from "./tokenize";
import type { ChatAssets } from "./types";

const assets: ChatAssets = {
  badges: {},
  cheermotes: {},
  thirdPartyEmotes: {
    catJAM: { name: "catJAM", url_2x: "https://e/2x", url_4x: "https://e/4x", provider: "7tv" } as never,
  },
};
const text = (value: string) => [{ type: "text" as const, text: value }];

describe("tokenizeChatMessage", () => {
  test("a known code becomes an emote", () => {
    expect(tokenizeChatMessage(text("hi catJAM"), assets)).toEqual([
      { kind: "text", text: "hi " },
      { kind: "emote", name: "catJAM", url: "https://e/2x", provider: "7tv", big: undefined },
    ]);
  });

  test("words every object has a property for stay words", () => {
    const line = "my constructor toString __proto__ hasOwnProperty";
    expect(tokenizeChatMessage(text(line), assets)).toEqual([{ kind: "text", text: line }]);
  });

  test("a cheermote prefix that isn't in the map draws without an image", () => {
    const cheer = [{ type: "cheermote" as const, text: "constructor100", cheermote: { prefix: "constructor", bits: 100, tier: 1 } }];
    expect(tokenizeChatMessage(cheer, assets)).toEqual([
      { kind: "cheermote", prefix: "constructor", bits: 100, url: undefined, color: undefined },
    ]);
  });
});
