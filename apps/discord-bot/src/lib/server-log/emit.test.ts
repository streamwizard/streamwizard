import { describe, expect, mock, test } from "bun:test";
import type { Guild } from "discord.js";

/**
 * Threads were filtered as if their parent channel were their category, so
 * message text from a thread under an ignored category, inside an open ticket
 * or inside a log channel was copied into the server log anyway.
 */

const OPEN_TICKET = "ticket-chan";
const LOG_CHANNEL = "log-chan";

// Read when the log is loaded. Only the id of our own server matters here.
Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  DISCORD_GUILD_ID: "g",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
});

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
const identity = await import("@repo/supabase/queries/users/identity");
mock.module("@repo/supabase/queries/users/identity", () => ({ ...identity, getUserIdentity: async () => null }));
mock.module("../log-channel/worker", () => ({
  getLogRoutingFor: async () => ({ ignoredChannelIds: ["ignored-cat"] }),
  getLogChannelIds: async () => new Set([LOG_CHANNEL]),
}));
mock.module("@/lib/tickets/ticket-activity", () => ({
  isOpenTicketChannel: async (_guildId: string, channelId: string) => channelId === OPEN_TICKET,
}));
mock.module("./audit", () => ({ findAuditEntry: async () => null }));

const { isLoggedChannel } = await import("./emit");

const guild = { id: "g", client: {} } as unknown as Guild;
const thread = (parentId: string, categoryId: string | null) => ({ channelId: "thread-1", parentId, categoryId });

describe("isLoggedChannel for threads", () => {
  test("a thread under an ignored category is not logged", async () => {
    expect(await isLoggedChannel(guild, thread("general", "ignored-cat"))).toBe(false);
  });

  test("a thread inside an open ticket channel is not logged", async () => {
    expect(await isLoggedChannel(guild, thread(OPEN_TICKET, "tickets-cat"))).toBe(false);
  });

  test("a thread inside a log channel is not logged", async () => {
    expect(await isLoggedChannel(guild, thread(LOG_CHANNEL, "staff-cat"))).toBe(false);
  });

  test("a thread in another server is not logged", async () => {
    const other = { id: "other", client: {} } as unknown as Guild;
    expect(await isLoggedChannel(other, thread("general", "community-cat"))).toBe(false);
  });

  test("an ordinary thread still is", async () => {
    expect(await isLoggedChannel(guild, thread("general", "community-cat"))).toBe(true);
  });
});
