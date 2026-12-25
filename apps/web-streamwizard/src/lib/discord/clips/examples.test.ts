import { expect, test } from "bun:test";
import { buildClipPost } from "@repo/discord-message/clips";
import { buildRecap } from "@repo/discord-message/recap";
import { exampleClip, exampleRecap, previewChannel } from "./examples";

const channel = previewChannel("Koala");

test("the example recap holds everything a recap can hold", () => {
  const recap = JSON.stringify(buildRecap({ ...exampleRecap(channel), text: "Thanks {streamer}!" }));
  for (const part of ["Thanks Koala!", "Elden Ring", "3h 24m", "Peak viewers:** 128", "New followers:** 37", "New subs:** 9", "He fell off again", "Chat called it", "https://www.twitch.tv/koala"]) {
    expect(recap).toContain(part);
  }
});

test("the example clip is a post Discord can show a player for", () => {
  const { content } = buildClipPost({ ...exampleClip(channel), text: "New from {streamer}: {title}, by {creator}" });
  expect(content).toStartWith("New from Koala: He fell off again, by Clyde\n");
  expect(content).toMatch(/\nhttps:\/\/clips\.twitch\.tv\/\w+$/);
});

test("without a Twitch name there still is an example", () => {
  expect(previewChannel(null)).toEqual({ name: "Wumpus", url: "https://www.twitch.tv/wumpus" });
});
