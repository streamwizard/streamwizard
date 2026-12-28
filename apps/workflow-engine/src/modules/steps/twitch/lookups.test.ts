import { expect, test } from "bun:test";
import { streamNowHandler } from "./lookups";
import { ctx, scope, servicesWith } from "./test-kit";

const channel = { title: "New title", game_name: "Minecraft", tags: ["English", "Chill"], broadcaster_language: "en" };
const lookUp = (stream: object | undefined) =>
  streamNowHandler.run({
    config: {},
    scope,
    ctx,
    services: servicesWith({ streams: { getStreamWithAppToken: async () => stream }, channels: { getChannelInformation: async () => channel } }),
  });

test("how long the stream is live, in words and in minutes, with the channel's own title", async () => {
  const started_at = new Date(Date.now() - 134 * 60_000).toISOString();
  expect(await lookUp({ started_at, viewer_count: 12, title: "Old title", game_name: "Tetris" })).toMatchObject({
    outputs: { live: true, viewers: 12, uptime: "2 hours, 14 minutes", uptimeMinutes: 134, title: "New title", category: "Minecraft", tags: "English, Chill", language: "en" },
  });
});

test("offline there is still a title and a category", async () => {
  expect(await lookUp(undefined)).toMatchObject({ outputs: { live: false, uptime: "", uptimeMinutes: 0, title: "New title", category: "Minecraft" } });
});
