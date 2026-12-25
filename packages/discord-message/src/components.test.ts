import { describe, expect, test } from "bun:test";
import { DiscordMessageFlag, type DiscordMessageComponent } from "@repo/discord-api";
import { COMPONENTS_V2_FLAG, countComponents, countText } from "./components";

const text = (content: string) => ({ type: 10 as const, content });
const picture = { type: 11 as const, media: { url: "https://cdn.example/a.png" } };

const nested: DiscordMessageComponent[] = [
  text("one"),
  {
    type: 17,
    components: [
      { type: 9, components: [text("two"), text("three")], accessory: picture },
      { type: 12, items: [{ media: { url: "https://cdn.example/b.png" } }] },
      { type: 24, items: [{ label: "A", components: [text("four")] }, { label: "B", components: [text("five"), text("six")] }] },
      { type: 1, components: [{ type: 2, style: 5, label: "Go", url: "https://twitch.tv" }] },
    ],
  },
];

test("the flag is the one Discord's API package sends", () => {
  expect(COMPONENTS_V2_FLAG).toBe(DiscordMessageFlag.IsComponentsV2);
});

describe("counting", () => {
  test("every nested component and a section's picture count, the parts of a fold-out don't", () => {
    // text, container, section + 2 texts + picture, gallery, fold-out + 3 texts, row + button.
    expect(countComponents(nested)).toBe(13);
    expect(countComponents([])).toBe(0);
  });

  test("text counts wherever it sits", () => {
    expect(countText(nested)).toBe("onetwothreefourfivesix".length);
  });
});
