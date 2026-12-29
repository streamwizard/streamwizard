import { afterEach, beforeEach, describe, expect, jest, mock, setSystemTime, test } from "bun:test";
import type { GuildChannel, Role } from "discord.js";
import * as bot from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";
import { rowsOf } from "@/test/fake-database";
import type { BroadcastResult } from "@repo/ws-client";

const told: { userId: string; type: string; payload: unknown }[] = [];
let answer: BroadcastResult = { ok: true };
const realClient = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realClient,
  broadcastToUser: async (userId: string, type: string, payload: unknown) => {
    told.push({ userId, type, payload });
    return answer;
  },
}));

await bot.startBot();
const { channelLooksDifferent, roleLooksDifferent, serverChanged } = await import("./dashboard-signal");
const { forgetServer } = await import("./sync-server");
const { env } = await import("@/lib/env");

const STREAMER = "90000000000000002";
const SETTLE_MS = 1_500;

beforeEach(() => {
  bot.resetBot();
  forgetServer(STREAMER);
  told.length = 0;
  answer = { ok: true };
  env.WS_SERVER_URL = "ws://ws-server.test";
  jest.useFakeTimers();
});
afterEach(() => {
  setSystemTime();
  jest.useRealTimers();
  delete env.WS_SERVER_URL;
});

/** The timers and the clock together. */
function pass(ms: number) {
  setSystemTime(Date.now() + ms);
  jest.advanceTimersByTime(ms);
}

async function wait(ms: number) {
  pass(ms);
  jest.useRealTimers();
  await bot.settle();
}

describe("telling the dashboard", () => {
  test("many changes at once are one message, to whoever has the server", async () => {
    linkServer(STREAMER);
    for (let i = 0; i < 30; i++) serverChanged(STREAMER);
    await wait(SETTLE_MS);
    const owner = rowsOf("discord_servers").find((row) => row.guild_id === STREAMER)!.user_id as string;
    expect(told).toEqual([{ userId: owner, type: "streamwizard.discord_server_changed", payload: { guild_id: STREAMER } }]);
  });

  test("a change just before the message gets one of its own after it", async () => {
    linkServer(STREAMER);
    serverChanged(STREAMER);
    pass(SETTLE_MS - 100);
    serverChanged(STREAMER);
    pass(100);
    await wait(SETTLE_MS);
    expect(told).toHaveLength(2);
  });

  test("nobody is told about a server that isn't a streamer's, or where nothing may start", async () => {
    linkServer(STREAMER, { has_plan: false });
    serverChanged(STREAMER);
    serverChanged(bot.OWN_SERVER);
    serverChanged("90000000000000003");
    await wait(SETTLE_MS);
    expect(told).toEqual([]);
  });

  test("without the address of ws-server nothing is sent", async () => {
    linkServer(STREAMER);
    delete env.WS_SERVER_URL;
    serverChanged(STREAMER);
    await wait(SETTLE_MS);
    expect(told).toEqual([]);
  });

  test("ws-server that is away is reported, not thrown", async () => {
    linkServer(STREAMER);
    answer = { ok: false, reason: "status", status: 503 };
    serverChanged(STREAMER);
    await wait(SETTLE_MS);
    expect(bot.reported).toHaveLength(1);
  });
});

describe("what the dashboard shows", () => {
  const overwrite = { id: "1", allow: { bitfield: 1024n }, deny: { bitfield: 0n } };
  const channel = { name: "welcome", type: 0, parentId: null, rawPosition: 1, topic: "old", permissionOverwrites: { cache: new Map([["1", overwrite]]) } };
  const role = { name: "Member", color: 0, rawPosition: 1, mentionable: false, hoist: false, permissions: { bitfield: 0n } };
  const channelBecomes = (patch: object) => channelLooksDifferent(channel as unknown as GuildChannel, { ...channel, ...patch } as unknown as GuildChannel);
  const roleBecomes = (patch: object) => roleLooksDifferent(role as unknown as Role, { ...role, ...patch } as unknown as Role);

  test("a name, a place and who may see it count, a topic doesn't", () => {
    expect(channelBecomes({ name: "hello" })).toBe(true);
    expect(channelBecomes({ rawPosition: 2 })).toBe(true);
    expect(channelBecomes({ parentId: "9" })).toBe(true);
    expect(channelBecomes({ permissionOverwrites: { cache: new Map([["1", { ...overwrite, deny: { bitfield: 1024n } }]]) } })).toBe(true);
    expect(channelBecomes({ topic: "new" })).toBe(false);
  });

  test("a role counts by its name, colour, place and what it may do", () => {
    for (const patch of [{ name: "VIP" }, { color: 5 }, { rawPosition: 2 }, { mentionable: true }, { permissions: { bitfield: 8n } }]) {
      expect(roleBecomes(patch)).toBe(true);
    }
    expect(roleBecomes({ hoist: true })).toBe(false);
  });
});
