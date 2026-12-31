import { afterEach, beforeEach, expect, it, mock, setSystemTime } from "bun:test";
import type { DiscordLivePost } from "@repo/supabase/queries/discord/live";

/**
 * A go-live post whose edit at the end of the stream failed. Discord and the
 * database are mocked; which posts are left open is tested with the query.
 */

let posts: DiscordLivePost[];
let edits: [string, string][];
let discordFails: number;
let reported: string[];
let asked: { after: Date; before: Date } | null;

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_error: unknown, context: string) => void reported.push(context) }));
const realReports = await import("@repo/supabase/queries/users/broadcaster-error");
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  ...realReports,
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => void reported.push(context),
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "token", DISCORD_GUILD_ID: "guild" } }));
const realIdentity = await import("@repo/supabase/queries/users/identity");
mock.module("@repo/supabase/queries/users/identity", () => ({ ...realIdentity, getUserIdentity: async () => ({ userId: "u1", discord: { userId: "d1" } }) }));
const realLive = await import("@repo/supabase/queries/discord/live");
mock.module("@repo/supabase/queries/discord/live", () => ({
  ...realLive,
  getLatestLivePost: async () => posts.at(-1) ?? null,
  listLivePostsLeftOpen: async (_client: unknown, posted: { after: Date; before: Date }) => {
    asked = posted;
    return posts.filter((post) => !post.ended_at && post.stream_id !== "live").map((post) => ({ post, endedAt: post.stream_id === "earlier" ? null : ENDED }));
  },
  markLivePostEnded: async (_client: unknown, id: string, endedAt: string) => {
    posts = posts.map((post) => (post.id === id ? { ...post, ended_at: endedAt } : post));
  },
}));
const realDiscord = await import("@repo/discord-api");
mock.module("@repo/discord-api", () => ({
  ...realDiscord,
  editDiscordChannelMessage: async (_channelId: string, messageId: string, payload: { embeds: { footer: { text: string } }[] }) => {
    if (discordFails-- > 0) throw new realDiscord.DiscordUnavailableError("Discord PATCH failed: 503", 503);
    edits.push([messageId, payload.embeds[0]!.footer.text]);
  },
}));

const { endGoLive } = await import("@/modules/discord-live/posts");
const { livePostSweeper } = await import("@/modules/discord-live/post-sweeper");

const STARTED = "2026-10-01T18:00:00.000Z";
const ENDED = "2026-10-01T20:00:00.000Z";
const NOW = "2026-10-01T20:05:00.000Z";

const post = (id: string, streamId: string): DiscordLivePost => ({
  id,
  broadcaster_id: "b1",
  user_id: "u1",
  stream_id: streamId,
  channel_id: "c1",
  message_id: `message-${id}`,
  title: "Title",
  game_name: "Game",
  user_login: "streamer",
  user_name: "Streamer",
  started_at: STARTED,
  posted_at: STARTED,
  ended_at: null,
  created_at: STARTED,
});

beforeEach(() => {
  setSystemTime(new Date(NOW));
  posts = [];
  edits = [];
  discordFails = 0;
  reported = [];
  asked = null;
});
afterEach(() => void setSystemTime());

it("ends a post that Discord didn't change at the end of the stream", async () => {
  posts = [post("p1", "s1")];
  discordFails = 2;
  expect(await endGoLive("b1", ENDED)).toBe("skipped");

  // Discord still doesn't answer: the post stays open for the next pass.
  expect(await livePostSweeper.run()).toBe(0);
  expect(reported).toEqual(["eventsub.stream-offline.discord-live", "discord-live-posts: end"]);

  expect(await livePostSweeper.run()).toBe(1);
  expect(edits).toEqual([["message-p1", "Ended. Streamed for 2h"]]);
  expect(posts[0]?.ended_at).toBe(ENDED);

  expect(await livePostSweeper.run()).toBe(0);
  expect(edits).toHaveLength(1);
});

it("also ends one that a newer post came after, without a duration nobody knows", async () => {
  posts = [post("p1", "earlier"), post("p2", "live")];
  expect(await livePostSweeper.run()).toBe(1);
  expect(edits).toEqual([["message-p1", "Ended"]]);
  expect(posts.map(({ ended_at }) => ended_at)).toEqual([new Date(NOW).toISOString(), null]);
});

it("leaves a post alone that a stream can still come back to, and gives up after three days", async () => {
  await livePostSweeper.run();
  expect(asked).toEqual({ after: new Date("2026-09-28T20:05:00.000Z"), before: new Date("2026-10-01T19:53:00.000Z") });
});
