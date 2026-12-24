import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ActivityIncrement } from "@repo/supabase/queries/discord/activity";

// In-memory stand-ins for the activity queries: who opted out, and what was written.
const optedOut = new Set<string>();
const increments: ActivityIncrement[] = [];
const deletes: { guildId: string; userId: string; optOut: boolean }[] = [];

// Read when the tracker is loaded. Nothing here goes anywhere.
Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
});

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
mock.module("@repo/supabase/queries/discord/activity", () => ({
  getActivitySettings: async () => null,
  getIgnoredChannelIds: async () => [],
  getOptedOutUserIds: async () => [...optedOut],
  getOpenVoiceSessions: async () => [],
  openVoiceSession: async () => "session-1",
  closeVoiceSession: async () => {},
  incrementDailyActivity: async (_client: unknown, inc: ActivityIncrement) => {
    increments.push(inc);
  },
  deleteMemberActivity: async (_client: unknown, guildId: string, userId: string, options: { optOut: boolean }) => {
    deletes.push({ guildId, userId, ...options });
    if (options.optOut) optedOut.add(userId);
  },
  optInToActivity: async (_client: unknown, _guildId: string, userId: string) => {
    optedOut.delete(userId);
  },
}));

const { recordMessage, recordReaction } = await import("./activity-tracker");
const { eraseMemberActivity, resumeMemberActivity } = await import("./member-privacy");

const GUILD = "guild-1";

function message(authorId: string) {
  return {
    guildId: GUILD,
    channelId: "channel-1",
    channel: { parentId: null },
    guild: null,
    author: { id: authorId, bot: false },
  } as unknown as Parameters<typeof recordMessage>[0];
}

function reaction(authorId: string) {
  return {
    message: { guildId: GUILD, channelId: "channel-1", channel: { parentId: null }, guild: null, author: { id: authorId, bot: false } },
  } as unknown as Parameters<typeof recordReaction>[0];
}

const user = (id: string) => ({ id, bot: false }) as unknown as Parameters<typeof recordReaction>[1];

beforeEach(async () => {
  increments.length = 0;
  deletes.length = 0;
  for (const id of [...optedOut]) await resumeMemberActivity(GUILD, id);
});

describe("member privacy", () => {
  test("a member who left is erased but not opted out", async () => {
    await eraseMemberActivity(GUILD, "leaver", { optOut: false });
    expect(deletes).toEqual([{ guildId: GUILD, userId: "leaver", optOut: false }]);

    await recordMessage(message("leaver"));
    expect(increments.map((i) => i.userId)).toEqual(["leaver"]);
  });

  test("/privacy delete erases and stops counting messages", async () => {
    await eraseMemberActivity(GUILD, "quiet", { optOut: true });
    expect(deletes).toEqual([{ guildId: GUILD, userId: "quiet", optOut: true }]);

    await recordMessage(message("quiet"));
    await recordMessage(message("loud"));
    expect(increments.map((i) => i.userId)).toEqual(["loud"]);
  });

  test("an opted-out member neither gives nor receives reactions", async () => {
    await eraseMemberActivity(GUILD, "quiet", { optOut: true });

    await recordReaction(reaction("quiet"), user("loud"));
    expect(increments).toEqual([{ guildId: GUILD, userId: "loud", date: expect.any(String), reactionsAdded: 1 }]);

    increments.length = 0;
    await recordReaction(reaction("loud"), user("quiet"));
    expect(increments).toEqual([{ guildId: GUILD, userId: "loud", date: expect.any(String), reactionsReceived: 1 }]);
  });

  test("/privacy resume counts the member again", async () => {
    await eraseMemberActivity(GUILD, "back", { optOut: true });
    await resumeMemberActivity(GUILD, "back");

    await recordMessage(message("back"));
    expect(increments.map((i) => i.userId)).toEqual(["back"]);
  });
});
