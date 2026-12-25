import { describe, expect, test } from "bun:test";
import type { DiscordCollapsible } from "@repo/discord-api";
import { COMPONENTS_V2_FLAG, countComponents, countText } from "./components";
import { buildRecap, type RecapClip, type RecapInput } from "./recap";

const clip = (id: string, patch: Partial<RecapClip> = {}): RecapClip => ({ id, title: `Clip ${id}`, creator: "Clyde", views: 12, ...patch });

const recap = (patch: Partial<RecapInput> = {}): RecapInput => ({
  streamer: "Wumpus",
  url: "https://twitch.tv/wumpus",
  title: "First playthrough",
  game: "Elden Ring",
  text: "",
  lengthSeconds: 2 * 3600 + 13 * 60,
  peakViewers: 1204,
  newFollowers: 31,
  newSubs: 4,
  clips: [clip("a"), clip("b", { creator: null, views: 1 }), clip("c", { views: null })],
  ...patch,
});

function cardOf(input: RecapInput) {
  const card = buildRecap(input)?.components.at(-1);
  if (card?.type !== 17) throw new Error("expected a card");
  return card.components;
}
const factsOf = (input: RecapInput) => cardOf(input).flatMap((part) => (part.type === 10 ? [part.content] : []))[1] ?? null;
const foldoutOf = (input: RecapInput) => cardOf(input).find((part): part is DiscordCollapsible => part.type === 24);

describe("buildRecap", () => {
  test("a silent new-style message with a card", () => {
    const payload = buildRecap(recap({ text: "@everyone thanks for watching {streamer}" }));
    expect(payload).toMatchObject({ flags: COMPONENTS_V2_FLAG, allowed_mentions: { parse: [] } });
    expect(payload!.components).toHaveLength(2);
    expect(payload!.components[0]).toMatchObject({ type: 10, content: expect.stringMatching(/thanks for watching Wumpus$/) });
    expect(JSON.stringify(payload)).not.toContain("@everyone");
    expect(cardOf(recap())[0]).toEqual({ type: 10, content: "### Recap of Wumpus's stream\nFirst playthrough\nElden Ring" });
  });

  test("lists what is known", () => {
    expect(factsOf(recap())).toBe("**Length:** 2h 13m\n**Peak viewers:** 1,204\n**New followers:** 31\n**New subs:** 4");
  });

  test("an unknown number has no line, a real zero does", () => {
    expect(factsOf(recap({ peakViewers: null, newFollowers: 0, newSubs: null }))).toBe("**Length:** 2h 13m\n**New followers:** 0");
    expect(factsOf(recap({ lengthSeconds: null, peakViewers: null, newFollowers: null, newSubs: null }))).toBeNull();
  });

  test("top clips fold out, five at most, best first", () => {
    expect(foldoutOf(recap())).toEqual({
      type: 24,
      items: [
        {
          label: "Top clips",
          components: [
            {
              type: 10,
              content: [
                "1. [Clip a](https://clips.twitch.tv/a), by Clyde, 12 views",
                "2. [Clip b](https://clips.twitch.tv/b), 1 view",
                "3. [Clip c](https://clips.twitch.tv/c), by Clyde",
              ].join("\n"),
            },
          ],
        },
      ],
    });
    const many = foldoutOf(recap({ clips: Array.from({ length: 9 }, (_, i) => clip(`c${i}`)) }));
    const [list] = many!.items[0]!.components;
    expect(list?.type === 10 && list.content.split("\n").length).toBe(5);
    expect(foldoutOf(recap({ clips: [] }))).toBeUndefined();
  });

  test("a clip title can't break out of its link", () => {
    const [list] = foldoutOf(recap({ clips: [clip("a", { title: "x](https://evil.example) [y" })] }))!.items[0]!.components;
    expect(list?.type === 10 && list.content).toContain("](https://clips.twitch.tv/a)");
    expect(list?.type === 10 && list.content).not.toContain("https://evil.example");
  });

  test("with nothing known there is no recap", () => {
    const nothing = { lengthSeconds: null, peakViewers: null, newFollowers: null, newSubs: null, clips: [] };
    expect(buildRecap(recap(nothing))).toBeNull();
    expect(buildRecap(recap({ ...nothing, clips: [clip("a")] }))).not.toBeNull();
  });

  test("stays inside Discord's limits with everything as long as it gets", () => {
    const long = "\\*".repeat(400);
    const payload = buildRecap(
      recap({ streamer: long, title: long, game: long, text: "{title} ".repeat(200), clips: Array.from({ length: 9 }, () => clip("a".repeat(128), { title: long, creator: long })) }),
    )!;
    expect(countText(payload.components)).toBeLessThanOrEqual(4000);
    expect(countComponents(payload.components)).toBeLessThanOrEqual(40);
  });
});
