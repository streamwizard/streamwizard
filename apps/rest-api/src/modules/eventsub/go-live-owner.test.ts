import { afterAll, expect, mock, spyOn, test } from "bun:test";

/**
 * One stream.online event through the registry, with the real steps behind it:
 * user state, Discord, workflows and the first round of the watcher. Each of
 * them needs the user whose channel it is, which is looked up once.
 */

const stream = {
  id: "s1",
  user_id: "b1",
  user_name: "Streamer",
  started_at: new Date(Date.now() - 60_000).toISOString(),
  title: "Title",
  game_id: "g",
  game_name: "Game",
  viewer_count: 42,
};

/** The reads that go from the Twitch channel to its user. */
const ownerLookups: string[] = [];
/** Which user each step worked for. */
const workedFor: [string, unknown][] = [];

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "token", DISCORD_GUILD_ID: "guild" } }));
mock.module("@repo/sentry", () => ({ reportError: (error: unknown, context: string) => void workedFor.push([context, error]) }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUser,
  getTwitchIntegrationByBroadcasterId: async () => {
    ownerLookups.push("integration");
    return { data: { user_id: "u1" }, error: null };
  },
  getUserPreferencesByUserId: async (_client: unknown, userId: string) => {
    workedFor.push(["preferences", userId]);
    return { sync_clips_on_end: true };
  },
}));
mock.module("@repo/supabase/queries/users/identity", () => ({
  getUserIdentity: async (_client: unknown, by: { userId?: string; twitchUserId?: string }) => {
    if (by.twitchUserId) ownerLookups.push("identity");
    return { userId: "u1", discord: { userId: "d1", username: null } };
  },
}));
const realDiscordQueries = await import("@repo/supabase/queries/discord/discord");
mock.module("@repo/supabase/queries/discord/discord", () => ({
  ...realDiscordQueries,
  getGuildSettings: async () => ({ live_enabled: false, live_role_id: null }),
}));
const realLiveStatus = await import("@repo/supabase/queries/stream/live-status");
mock.module("@repo/supabase/queries/stream/live-status", () => ({
  ...realLiveStatus,
  keepPendingOnline: async () => {},
  takePendingOnline: async () => true,
  upsertBroadcasterLiveStatus: async () => {},
}));
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({ ...realVods, upsertVod: async () => {}, setVodVideoId: async () => true }));
mock.module("@repo/supabase/queries/stream/viewer-counts", () => ({ insertViewerCount: async () => {} }));
mock.module("@repo/logger", () => ({ streamEventsLogger: { logTwitchEvent: async () => {} } }));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    streams = { getStreamWithAppToken: async () => stream };
    videos = { getVods: async () => ({ data: [{ id: "v1", stream_id: "s1" }] }) };
    clips = { getClips: async () => ({ data: [], pagination: {} }) };
  },
}));
mock.module("@/lib/platform-events", () => ({ logStreamOnlineFailed: async () => {} }));
// Never the real requests.
const realDiscord = await import("@repo/discord-api");
mock.module("@repo/discord-api", () => ({
  ...realDiscord,
  DiscordApi: class {},
  sendDiscordChannelMessage: async () => ({ id: "m1" }),
  editDiscordChannelMessage: async () => ({ id: "m1" }),
}));
mock.module("@/modules/workflows/intake", () => ({
  workflowIntake: null,
  streamWentLive: async (userId: string) => void workedFor.push(["workflows", userId]),
  streamWentOffline: async () => {},
}));

const { HandlerRegistry } = await import("./registry");
const { handleStreamOnline } = await import("./handlers/stream-online");
const { liveStreamWatcher } = await import("@/modules/streams/live-stream-watcher");
const { userStateService } = await import("@/lib/user-state");
// It keeps the Discord client it makes, and role.test.ts needs its own.
spyOn(await import("@/modules/discord-live/role"), "grantLiveRole").mockResolvedValue("skipped");
spyOn(await import("@/modules/discord-servers/stream-events"), "discordServersOnStreamStart").mockImplementation(
  ({ userId }) => void workedFor.push(["discord servers", userId]),
);
spyOn(userStateService, "resetStreamStates").mockResolvedValue(undefined as never);
spyOn(userStateService, "setMany").mockImplementation((async (userId: string) => void workedFor.push(["user state", userId])) as never);

afterAll(() => {
  liveStreamWatcher.unwatch("b1");
  mock.restore();
});

test("whose channel went live is looked up once, for every step", async () => {
  const registry = new HandlerRegistry();
  registry.registerTwitchHandler("stream.online", handleStreamOnline);

  const event = { id: "s1", type: "live", broadcaster_user_id: "b1", broadcaster_user_name: "Streamer", started_at: stream.started_at };
  expect(await registry.processTwitchEvent("stream.online", event as never, { broadcaster_user_id: "b1" }, new Date())).toBe("done");
  // The Discord step and the watcher's first round go on after the handler.
  await Bun.sleep(5);

  expect(ownerLookups).toEqual(["integration"]);
  // The preferences are read for the Discord post and for the clips.
  expect([...workedFor].sort()).toEqual([
    ["discord servers", "u1"],
    ["preferences", "u1"],
    ["preferences", "u1"],
    ["user state", "u1"],
    ["workflows", "u1"],
  ]);
});
