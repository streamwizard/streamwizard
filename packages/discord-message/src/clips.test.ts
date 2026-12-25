import { describe, expect, test } from "bun:test";
import type { DiscordMessagePayload } from "@repo/discord-api";
import { buildClipPost, clipText, clipUrl, type ClipPostInput } from "./clips";

const clip = (patch: Partial<ClipPostInput> = {}): ClipPostInput => ({
  clipId: "FunnyClip-abc_123",
  title: "He fell off again",
  creator: "Clyde",
  streamer: "Wumpus",
  text: "",
  ...patch,
});
const URL_LINE = "https://clips.twitch.tv/FunnyClip-abc_123";

describe("buildClipPost", () => {
  test("a plain message with the bare link on its own line, which is what gets a player", () => {
    const payload: DiscordMessagePayload = buildClipPost(clip());
    expect(payload).toEqual({
      content: `**He fell off again**\nClipped by Clyde\n${URL_LINE}`,
      allowed_mentions: { parse: [] },
    });
  });

  test("the streamer's text goes above it, and nothing in it pings", () => {
    const { content, allowed_mentions } = buildClipPost(clip({ text: "@everyone new clip of {streamer} by {creator}: {title}", creator: "<@42>" }));
    expect(content.split("\n")[0]).toMatch(/new clip of Wumpus by .*42.*: He fell off again$/);
    expect(content).not.toMatch(/@everyone|<@/);
    expect(allowed_mentions).toEqual({ parse: [] });
  });

  test("an address in the title gets no preview of its own", () => {
    const { content } = buildClipPost(clip({ title: "look https://evil.example/x" }));
    expect(content.match(/https:\/\//g)).toHaveLength(1);
  });

  test("no invite in a title or a name either, with or without https", () => {
    const { content } = buildClipPost(clip({ title: "discord.gg/one https://discord.gg/two", creator: "discord.gg/three", streamer: "discord.gg/four", text: "{streamer}" }));
    expect(content).not.toContain("discord.gg/");
    expect(content.replaceAll("\u200b", "")).toContain("discord.gg/one");
  });

  test("markdown in an address is still shown as typed", () => {
    expect(clipText("https://a.b](https://evil.example) **x**", 100).replaceAll("\u200b", "")).toBe(
      "https://a.b\\](https://evil.example) \\*\\*x\\*\\*",
    );
  });

  test("an unknown creator and an empty title leave no line behind", () => {
    expect(buildClipPost(clip({ creator: null, title: " " })).content).toBe(URL_LINE);
  });

  test("a long text gives way to the link", () => {
    const { content } = buildClipPost(clip({ text: "😀{title}".repeat(400) }));
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content.endsWith(`\n${URL_LINE}`)).toBe(true);
    expect(content).not.toMatch(/\p{Cs}/u);
  });
});

test("only a clip id makes a link", () => {
  expect(clipUrl("abc")).toBe("https://clips.twitch.tv/abc");
  expect(() => clipUrl("../wumpus")).toThrow();
});
