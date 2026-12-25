import { describe, expect, test } from "bun:test";
import type { DiscordMessageBody, DiscordMessageComponent } from "@repo/discord-api";
import {
  alertStream,
  buildEndedAlert,
  buildLiveAlert,
  buildUpdatedAlert,
  liveAlertInput,
  PREVIEW_AFTER_MS,
  sampleAlertFacts,
  type AlertFacts,
  type LiveAlertInput,
} from "./alerts";
import { COMPONENTS_V2_FLAG, countComponents, countText, type ComponentsPayload } from "./components";

const ROLE_ID = "123456789012345678";
const PREVIEW = "https://static-cdn.jtvnw.net/previews-ttv/live_user_wumpus-1280x720.jpg";
const BOX_ART = "https://static-cdn.jtvnw.net/ttv-boxart/1-285x380.jpg";

const live = (patch: Partial<LiveAlertInput> = {}): LiveAlertInput => ({
  streamer: "Wumpus",
  url: "https://twitch.tv/wumpus",
  title: "First playthrough",
  game: "Elden Ring",
  avatarUrl: "https://static-cdn.jtvnw.net/avatar.png",
  text: "{streamer} plays {game}: {url}",
  previewUrl: PREVIEW,
  previewVersion: 7,
  boxArtUrl: BOX_ART,
  ...patch,
});

/** Every text in the message, top to bottom. */
const textsOf = (components: readonly DiscordMessageComponent[]): string[] =>
  components.flatMap((component) => {
    if (component.type === 10) return [component.content];
    return component.type === 9 || component.type === 17 ? textsOf(component.components) : [];
  });
const texts = (payload: ComponentsPayload) => textsOf(payload.components);
const json = (payload: ComponentsPayload) => JSON.stringify(payload);

describe("the first post", () => {
  test("is a new-style message with the text above a card", () => {
    const payload: DiscordMessageBody = buildLiveAlert(live(), null);
    expect(payload).toEqual({
      flags: COMPONENTS_V2_FLAG,
      allowed_mentions: { parse: [] },
      components: [
        { type: 10, content: "Wumpus plays Elden Ring: https://twitch.tv/wumpus" },
        {
          type: 17,
          accent_color: 0x9146ff,
          components: [
            {
              type: 9,
              components: [
                { type: 10, content: "### First playthrough" },
                { type: 10, content: "**Wumpus** is live on Twitch\nElden Ring" },
              ],
              accessory: { type: 11, media: { url: "https://static-cdn.jtvnw.net/avatar.png" } },
            },
            { type: 12, items: [{ media: { url: `${PREVIEW}?t=7` }, description: "Preview of Wumpus's stream" }] },
            { type: 1, components: [{ type: 2, style: 5, label: "Watch", url: "https://twitch.tv/wumpus" }] },
          ],
        },
      ],
    });
  });

  test("without a preview the game's cover stands there, named even when Twitch has no game", () => {
    const coverOf = (game: string | null) => /"description":"(Cover of [^"]*)"/.exec(json(buildLiveAlert(live({ previewUrl: null, game }), null)))?.[1];
    expect([coverOf("Elden Ring"), coverOf(""), coverOf(null)]).toEqual(["Cover of Elden Ring", "Cover of the game", "Cover of the game"]);
  });

  test("pings on a line of its own, and allows exactly that ping", () => {
    const everyone = buildLiveAlert(live(), "everyone");
    expect(everyone.components[0]).toEqual({ type: 10, content: "@everyone" });
    expect(everyone.allowed_mentions).toEqual({ parse: ["everyone"] });

    const here = buildLiveAlert(live(), "here");
    expect(here.components[0]).toEqual({ type: 10, content: "@here" });
    expect(here.allowed_mentions).toEqual({ parse: ["everyone"] });

    const role = buildLiveAlert(live(), ROLE_ID);
    expect(role.components[0]).toEqual({ type: 10, content: `<@&${ROLE_ID}>` });
    expect(role.allowed_mentions).toEqual({ parse: [], roles: [ROLE_ID] });
  });

  test("a ping that isn't one of those is an error, not a silent post", () => {
    expect(() => buildLiveAlert(live(), "admins")).toThrow();
  });

  test("mentions in the streamer's text, the title or the game are broken, also when two parts make one", () => {
    const payload = buildLiveAlert(
      live({ text: `@everyone <@&${ROLE_ID}> @{game} <{title}`, title: "@here <@42>", game: "everyone", streamer: "@everyone" }),
      "everyone",
    );
    const [ping, ...rest] = texts(payload);
    expect(ping).toBe("@everyone");
    for (const text of rest) expect(text).not.toMatch(/@(everyone|here)|<@/);
  });

  test("a title can't restyle the card", () => {
    expect(texts(buildLiveAlert(live({ title: "**50%** off\n# [free](https://a.b)" }), null))).toContain(
      "### \\*\\*50%\\*\\* off # \\[free\\](https://a.b)",
    );
  });

  test("a preview address that already has a query keeps it", () => {
    expect(json(buildLiveAlert(live({ previewUrl: `${PREVIEW}?a=1` }), null))).toContain(`${PREVIEW}?a=1&t=7`);
  });

  test("box art stands in for a missing preview, and no picture is no empty block", () => {
    const withArt = json(buildLiveAlert(live({ previewUrl: null }), null));
    expect(withArt).toContain(BOX_ART);
    expect(withArt).not.toContain(PREVIEW);
    const bare = buildLiveAlert(live({ previewUrl: null, boxArtUrl: null, avatarUrl: null }), null);
    expect(json(bare)).not.toContain('"type":12');
    expect(json(bare)).not.toContain('"type":9,');
    expect(texts(bare)).toContain("### First playthrough");
  });

  test("an unknown title and game leave no blank lines, and no text leaves no empty part", () => {
    expect(texts(buildLiveAlert(live({ title: null, game: null, text: "  " }), null))).toEqual(["### Wumpus", "**Wumpus** is live on Twitch"]);
  });
});

describe("size", () => {
  const emoji = "👨‍👩‍👧‍👦";

  test("a text that grows past Discord's limit is cut, the card stays whole and emoji too", () => {
    const payload = buildLiveAlert(live({ text: "{title} ".repeat(180), title: emoji.repeat(12) }), "everyone");
    expect(countText(payload.components)).toBeLessThanOrEqual(4000);
    expect(countText(payload.components)).toBeGreaterThan(3900);
    expect(countComponents(payload.components)).toBeLessThanOrEqual(40);
    const [, text, title] = texts(payload);
    expect(text!.endsWith("…")).toBe(true);
    expect(text!.slice(0, -1).replaceAll(emoji, "").trim()).toBe("");
    expect(title).toBe(`### ${emoji.repeat(12)}`);
  });

  test("a very long title is cut in the card", () => {
    const [, title] = texts(buildLiveAlert(live({ title: "😀".repeat(500) }), null));
    expect(title!.length).toBeLessThanOrEqual("### ".length + 200);
    expect(title).not.toMatch(/\p{Cs}/u);
  });
});

test("an update shows the new facts and never pings", () => {
  const payload = buildUpdatedAlert(live({ title: "Now with friends", game: "Fortnite", previewVersion: 8 }));
  expect(payload.flags).toBe(COMPONENTS_V2_FLAG);
  expect(payload.allowed_mentions).toEqual({ parse: [] });
  expect(texts(payload)).toEqual([
    "Wumpus plays Fortnite: https://twitch.tv/wumpus",
    "### Now with friends",
    "**Wumpus** is live on Twitch\nFortnite",
  ]);
  expect(json(payload)).toContain(`${PREVIEW}?t=8`);
});

describe("the end", () => {
  test("says how long it was, without a preview, a ping or the call to watch", () => {
    const payload = buildEndedAlert({ ...live(), lengthSeconds: 2 * 3600 + 13 * 60 });
    expect(payload.flags).toBe(COMPONENTS_V2_FLAG);
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(texts(payload)).toEqual(["### First playthrough", "**Wumpus** was live for 2h 13m\nElden Ring"]);
    expect(json(payload)).not.toContain('"type":12');
    expect(json(payload)).toContain('"label":"Go to channel"');
  });

  test("an unknown length isn't made up", () => {
    expect(texts(buildEndedAlert({ ...live(), lengthSeconds: null }))[1]).toBe("**Wumpus** was live on Twitch\nElden Ring");
  });
});

describe("the input from what Twitch says", () => {
  const startedAt = new Date("2027-03-01T20:00:00Z");
  const facts: AlertFacts = {
    login: "wumpus",
    name: "Wumpus",
    avatarUrl: null,
    title: "First playthrough",
    game: "Elden Ring",
    boxArtUrl: "https://static-cdn.jtvnw.net/ttv-boxart/1-{width}x{height}.jpg",
    startedAt,
  };
  const pictureOf = (now: Date) => {
    const found = /"url":"(https:\/\/static-cdn[^"]+)"/.exec(json(buildLiveAlert(liveAlertInput(facts, "", now), null)));
    return found?.[1];
  };

  test("a stream that just started shows the game's cover, and later its own picture, a new one each time", () => {
    const [ready, later] = [PREVIEW_AFTER_MS, PREVIEW_AFTER_MS + 10 * 60_000].map((after) => new Date(startedAt.getTime() + after));
    expect(pictureOf(startedAt)).toBe(BOX_ART);
    expect(pictureOf(ready!)).toStartWith(`${PREVIEW}?t=`);
    expect(pictureOf(later!)).toStartWith(`${PREVIEW}?t=`);
    expect(pictureOf(later!)).not.toBe(pictureOf(ready!));
  });

  test("names the channel, with a link to it", () => {
    expect(alertStream(facts)).toEqual({
      streamer: "Wumpus",
      url: "https://twitch.tv/wumpus",
      title: "First playthrough",
      game: "Elden Ring",
      avatarUrl: null,
    });
  });

  test("the sample is a whole post without a stream", () => {
    const post = buildLiveAlert(liveAlertInput(sampleAlertFacts({ login: "wumpus", name: "Wumpus", avatarUrl: null }), "{streamer} plays {game}"), null);
    expect(texts(post)).toContain("Wumpus plays Just Chatting");
    expect(json(post)).not.toContain("{width}");
    expect(json(post)).toContain("https://twitch.tv/wumpus");
  });
});
