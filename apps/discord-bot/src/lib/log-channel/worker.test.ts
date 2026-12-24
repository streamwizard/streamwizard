import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Client } from "discord.js";
import type { LogRouting, PlatformEvent } from "@repo/supabase/queries/platform/events";

/**
 * Platform events (signups, plans, bans) carry no guild id. They went to the
 * first server with log settings, whichever server that was.
 */

const OWN = "own-server";
const OTHER = "other-server";

const env: { DISCORD_GUILD_ID?: string } = { DISCORD_GUILD_ID: OWN };
let routings: LogRouting[] = [];
const sent: string[] = [];

mock.module("../env", () => ({ env }));
mock.module("@/lib/env", () => ({ env }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
const events = await import("@repo/supabase/queries/platform/events");
mock.module("@repo/supabase/queries/platform/events", () => ({ ...events, listLogRoutings: async () => routings }));
mock.module("./message", () => ({
  sendLogMessage: async (channel: { id: string }) => {
    sent.push(channel.id);
    return { id: "message" };
  },
}));

const { deliverPlatformEvent, getLogRoutingFor, invalidateLogSettingsCache } = await import("./worker");

const routing = (guildId: string): LogRouting => ({
  guildId,
  defaultChannelId: `${guildId}-log`,
  ignoredChannelIds: [],
  events: {},
});

const client = {
  guilds: { cache: new Map([OWN, OTHER].map((id) => [id, {}])) },
  channels: {
    fetch: async (id: string) => ({
      id,
      guildId: id.replace(/-log$/, ""),
      isSendable: () => true,
      isDMBased: () => false,
    }),
  },
} as unknown as Client;

const signup = { id: 1, event_type: "user.signed_up", payload: {} } as unknown as PlatformEvent;

beforeEach(() => {
  env.DISCORD_GUILD_ID = OWN;
  sent.length = 0;
  invalidateLogSettingsCache();
});

afterAll(() => mock.restore());

describe("where a platform event goes", () => {
  test("to our own server, also when another server's settings come first", async () => {
    routings = [routing(OTHER), routing(OWN)];
    expect(await deliverPlatformEvent(client, signup)).toEqual({ status: "delivered", discordMessageId: "message" });
    expect(sent).toEqual([`${OWN}-log`]);
  });

  test("nowhere when only another server has a log channel", async () => {
    routings = [routing(OTHER)];
    expect(await deliverPlatformEvent(client, signup)).toEqual({ status: "skipped", reason: "No log channel set" });
    expect(sent).toEqual([]);
  });
});

describe("server events", () => {
  test("are logged for our own server", async () => {
    routings = [routing(OTHER), routing(OWN)];
    expect((await getLogRoutingFor(client, OWN))?.guildId).toBe(OWN);
  });

  test("are not logged for any other server", async () => {
    routings = [routing(OTHER), routing(OWN)];
    expect(await getLogRoutingFor(client, OTHER)).toBeNull();
  });
});

test("without DISCORD_GUILD_ID (local development) the server with log settings still counts", async () => {
  delete env.DISCORD_GUILD_ID;
  routings = [routing(OTHER)];
  expect((await getLogRoutingFor(client))?.guildId).toBe(OTHER);
});
